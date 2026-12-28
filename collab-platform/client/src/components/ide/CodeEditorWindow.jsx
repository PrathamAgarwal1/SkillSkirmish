import React, { useState, useEffect, useRef } from 'react';
import Editor from '../../editor';
import { useEditorTheme } from '../../utils/theme';
import * as Y from 'yjs';
import { MonacoBinding } from 'y-monaco';
import { socket } from '../../socket';
import { createUpdateBatcher } from '../../collab/updateBatcher.js';
import FileHistoryPanel from './FileHistoryPanel';
import useEditorBreakpoints from './useEditorBreakpoints';
import { languageOf } from '../../utils/languages';
import { registerAIAutocomplete } from '../AI/CodeSuggestionOverlay';

// Cursor color palette for remote collaborators
const CURSOR_COLORS = [
    '#FF6B6B', '#4ECDC4', '#45B7D1', '#96CEB4',
    '#FFEAA7', '#DDA0DD', '#98D8C8', '#F7DC6F'
];

const CodeEditorWindow = ({
    currentFile = null,
    fileContent = '',
    onContentChange,
    onSaveFile,
    projectId = null,
    user = null,
    dbg,           // from useDebugger
    reveal = null // { line, column }: jump there
}) => {
    const editorTheme = useEditorTheme();
    const [content, setContent] = useState(fileContent);
    const [isDirty, setIsDirty] = useState(false);
    const [isConnected, setIsConnected] = useState(socket.connected);
    const [isEditorMounted, setIsEditorMounted] = useState(false);
    const [collaborators, setCollaborators] = useState([]); // others editing this same file
    const [showHistory, setShowHistory] = useState(false);
    const editorRef = useRef(null);
    const monacoRef = useRef(null);
    const cleanupRef = useRef(null);   // ends live editing of this file
    const aiCleanupRef = useRef(null); // apart from it: live editing starts and ends while the file is open

    // Yjs refs
    const ydocRef = useRef(null);
    const bindingRef = useRef(null);
    const isCollabActiveRef = useRef(false);
    const prevFileIdRef = useRef(null);
    const remoteCursorsRef = useRef(new Map()); // socketId -> decorationIds
    const presenceRef = useRef(new Map()); // socketId -> { userId, username, activeFileId } (from the server)
    const cursorStateRef = useRef(new Map()); // socketId -> { cursor, timer } (name-tag fade-out)
    const currentFileIdRef = useRef(null);
    currentFileIdRef.current = currentFile?._id || null;

    // Sync internal content state when fileContent prop changes (new file selected)
    // Only used when collab is NOT active (fallback mode)
    useEffect(() => {
        if (!isCollabActiveRef.current) {
            setContent(fileContent);
            setIsDirty(false);
        }
    }, [fileContent]);

    // Cleanup autocomplete on unmount
    useEffect(() => () => aiCleanupRef.current?.(), []);

    // Setup socket connection listener for reactive collab initialization
    useEffect(() => {
        const onConnect = () => setIsConnected(true);
        const onDisconnect = () => setIsConnected(false);

        socket.on('connect', onConnect);
        socket.on('disconnect', onDisconnect);

        return () => {
            socket.off('connect', onConnect);
            socket.off('disconnect', onDisconnect);
        };
    }, []);

    // Jump to a search result or an error. The file's text may arrive after the editor (or be replaced
    // once live editing starts), so keep trying for a moment.
    useEffect(() => {
        const editor = editorRef.current;
        if (!reveal || !editor || !isEditorMounted) return undefined;
        const jump = () => {
            if ((editor.getModel()?.getLineCount() || 0) < reveal.line) return;
            editor.setPosition({ lineNumber: reveal.line, column: reveal.column || 1 });
            editor.revealLineInCenter(reveal.line);
        };
        jump();
        editor.focus();
        const waiting = editor.onDidChangeModelContent((e) => { if (e.isFlush) setTimeout(jump); });
        const stop = setTimeout(() => waiting.dispose(), 3000);
        return () => { clearTimeout(stop); waiting.dispose(); };
    }, [reveal, isEditorMounted]);

    // --- WHO'S HERE: presence for this project (names for cursors, avatars, removing stale cursors) ---
    useEffect(() => {
        if (!projectId) return undefined;
        const apply = (list) => {
            if (!Array.isArray(list)) return;
            presenceRef.current = new Map(list.map(p => [p.socketId, p]));
            const fileId = currentFileIdRef.current;
            const here = list.filter(p => p.socketId !== socket.id && fileId && p.activeFileId === fileId);
            setCollaborators(here);
            // Cursors of people who closed this file or left
            const hereIds = new Set(here.map(p => p.socketId));
            for (const id of [...remoteCursorsRef.current.keys()]) {
                if (!hereIds.has(id)) removeRemoteCursor(editorRef.current, id);
            }
        };
        socket.on('collab:presence', apply);
        socket.emit('collab:get-presence', { projectId }, apply);
        return () => socket.off('collab:presence', apply);
    }, [projectId, currentFile?._id]);

    // --- COLLABORATIVE EDITING SETUP ---
    useEffect(() => {
        if (!isEditorMounted || !editorRef.current || !currentFile || !currentFile._id || !projectId || !isConnected) {
            return;
        }

        const fileId = currentFile._id;
        const editor = editorRef.current;
        const monaco = monacoRef.current;

        // If same file, skip re-initialization
        if (prevFileIdRef.current === fileId && isCollabActiveRef.current) {
            return;
        }

        // Clean up previous file's collaboration
        cleanupCollab();

        prevFileIdRef.current = fileId;

        // Join the file for collaborative editing
        socket.emit('collab:open-file', {
            projectId,
            fileId,
            fileName: currentFile.name
        }, (response) => {
            if (!response || response.error) {
                console.warn('[collab] Failed to open file:', response?.error);
                // Fallback: use non-collaborative mode
                return;
            }

            try {
                // Create Yjs document
                const ydoc = new Y.Doc();
                ydocRef.current = ydoc;

                // Apply server state if available
                if (response.state) {
                    const uint8State = new Uint8Array(response.state);
                    Y.applyUpdate(ydoc, uint8State);
                }

                const ytext = ydoc.getText('monaco');

                // Create Monaco binding — this takes over content management
                const binding = new MonacoBinding(
                    ytext,
                    editor.getModel(),
                    new Set([editor])
                );
                bindingRef.current = binding;
                isCollabActiveRef.current = true;

                // Listen for remote updates from server
                const handleRemoteUpdate = ({ update, senderId }) => {
                    if (senderId === socket.id) return; // Skip own updates
                    try {
                        Y.applyUpdate(ydoc, new Uint8Array(update), 'remote');
                    } catch (err) {
                        console.error('[collab] Error applying remote update:', err);
                    }
                };
                socket.on('collab:sync-update', handleRemoteUpdate);

                // Send local updates to server
                const outgoing = createUpdateBatcher(update => socket.emit('collab:sync-update', { projectId, fileId, update }));
                const handleLocalUpdate = (update, origin) => {
                    // Don't send updates that originated from remote sync
                    if (origin === 'remote' || origin === socket) return;
                    outgoing.add(update);
                };
                ydoc.on('update', handleLocalUpdate);

                // Track content changes for dirty state and parent callback
                const handleYTextChange = () => {
                    const currentContent = ytext.toString();
                    setIsDirty(true);
                    onContentChange(currentContent);
                };
                ytext.observe(handleYTextChange);

                // Listen for remote cursor updates
                const handleRemoteCursor = ({ socketId: remoteSocketId, cursor }) => {
                    if (remoteSocketId === socket.id) return;
                    updateRemoteCursor(editor, monaco, remoteSocketId, cursor);
                };
                socket.on('collab:cursor-update', handleRemoteCursor);

                // Someone just opened this file: tell them where we are
                const sendCursor = () => {
                    const position = editor.getPosition();
                    const selection = editor.getSelection();
                    if (!position) return;
                    socket.emit('collab:cursor-update', {
                        projectId,
                        fileId,
                        cursor: {
                            position,
                            selection: selection ? {
                                startLineNumber: selection.startLineNumber,
                                startColumn: selection.startColumn,
                                endLineNumber: selection.endLineNumber,
                                endColumn: selection.endColumn
                            } : null,
                            username: user?.username || 'Anonymous'
                        }
                    });
                };
                const handleCursorRequest = (data) => { if (data?.fileId === fileId) sendCursor(); };
                socket.on('collab:cursor-request', handleCursorRequest);

                // Send own cursor position on selection change
                const cursorDisposable = editor.onDidChangeCursorPosition((e) => {
                    const selection = editor.getSelection();
                    socket.emit('collab:cursor-update', {
                        projectId,
                        fileId,
                        cursor: {
                            position: e.position,
                            selection: selection ? {
                                startLineNumber: selection.startLineNumber,
                                startColumn: selection.startColumn,
                                endLineNumber: selection.endLineNumber,
                                endColumn: selection.endColumn
                            } : null,
                            username: user?.username || 'Anonymous'
                        }
                    });
                });

                // Store cleanup references
                cleanupRef.current = () => {
                    outgoing.flush();
                    socket.off('collab:sync-update', handleRemoteUpdate);
                    socket.off('collab:cursor-update', handleRemoteCursor);
                    socket.off('collab:cursor-request', handleCursorRequest);
                    ydoc.off('update', handleLocalUpdate);
                    ytext.unobserve(handleYTextChange);
                    cursorDisposable.dispose();
                    binding.destroy();
                    ydoc.destroy();

                    // Clear remote cursor decorations
                    clearAllRemoteCursors(editor);

                    isCollabActiveRef.current = false;
                    ydocRef.current = null;
                    bindingRef.current = null;
                };

                console.log(`[collab] Collaborative editing active for ${currentFile.name} (${response.userCount} users)`);
            } catch (err) {
                console.error('[collab] Error setting up collaborative editing:', err);
                isCollabActiveRef.current = false;
            }
        });

        return () => {
            // Close the file collaboration on unmount or file change
            // First: it sends the last edits, which the server only accepts while the file is open
            cleanupCollab();
            // Use captured fileId (not ref) since ref resets on remount
            if (isConnected) {
                socket.emit('collab:close-file', {
                    projectId,
                    fileId
                });
            }
        };
    }, [currentFile?._id, projectId, isConnected, isEditorMounted]);

    const cleanupCollab = () => {
        if (cleanupRef.current) {
            cleanupRef.current();
            cleanupRef.current = null;
        }
    };

    // --- REMOTE CURSOR RENDERING ---
    // Each collaborator gets their own color (by user, so it's stable across reconnects), a caret,
    // a selection highlight and a name tag that shows while they're active.
    const colorFor = (key) => CURSOR_COLORS[Math.abs(hashString(String(key))) % CURSOR_COLORS.length];
    const cursorClass = (socketId) => `rc-${String(socketId).replace(/[^a-zA-Z0-9_-]/g, '_')}`;

    const updateRemoteCursor = (editor, monaco, socketId, cursor, showName = true) => {
        if (!editor || !monaco || !cursor) return;

        // Names come from the server's presence list (not from the cursor message, which anyone could fake)
        const info = presenceRef.current.get(socketId);
        const username = info?.username || cursor.username || 'Someone';
        const color = colorFor(info?.userId || socketId);
        const cls = cursorClass(socketId);
        const lineCount = editor.getModel()?.getLineCount() || 1;
        const clampLine = (n) => Math.min(Math.max(1, n || 1), lineCount);

        const decorations = [];
        if (cursor.position) {
            const line = clampLine(cursor.position.lineNumber);
            decorations.push({
                range: new monaco.Range(line, cursor.position.column, line, cursor.position.column),
                options: {
                    afterContentClassName: `rc-caret ${cls}${showName ? ' rc-show' : ''}${line === 1 ? ' rc-below' : ''}`,
                    stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
                    hoverMessage: { value: `**${username}**` }
                }
            });
        }

        const sel = cursor.selection;
        if (sel && (sel.startLineNumber !== sel.endLineNumber || sel.startColumn !== sel.endColumn)) {
            decorations.push({
                range: new monaco.Range(clampLine(sel.startLineNumber), sel.startColumn, clampLine(sel.endLineNumber), sel.endColumn),
                options: {
                    className: `rc-sel ${cls}-sel`,
                    stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges
                }
            });
        }

        const prevDecorationIds = remoteCursorsRef.current.get(socketId) || [];
        remoteCursorsRef.current.set(socketId, editor.deltaDecorations(prevDecorationIds, decorations));
        injectCursorStyle(cls, color, username);

        // Show the name tag for a few seconds after each move, then just the caret
        if (showName) {
            const state = cursorStateRef.current.get(socketId) || {};
            clearTimeout(state.timer);
            const timer = setTimeout(() => updateRemoteCursor(editor, monaco, socketId, cursor, false), 3000);
            cursorStateRef.current.set(socketId, { cursor, timer });
        }
    };

    const removeRemoteCursor = (editor, socketId) => {
        const ids = remoteCursorsRef.current.get(socketId);
        if (ids && editor) editor.deltaDecorations(ids, []);
        remoteCursorsRef.current.delete(socketId);
        clearTimeout(cursorStateRef.current.get(socketId)?.timer);
        cursorStateRef.current.delete(socketId);
    };

    const clearAllRemoteCursors = (editor) => {
        if (!editor) return;
        for (const socketId of [...remoteCursorsRef.current.keys()]) removeRemoteCursor(editor, socketId);
    };

    // --- UTILITY ---
    const hashString = (str) => {
        let hash = 0;
        for (let i = 0; i < str.length; i++) {
            const char = str.charCodeAt(i);
            hash = ((hash << 5) - hash) + char;
            hash |= 0;
        }
        return hash;
    };

    // One <style> per collaborator: their color and name tag
    const injectCursorStyle = (cls, color, username) => {
        const styleId = `cursor-style-${cls}`;
        let styleEl = document.getElementById(styleId);
        if (!styleEl) {
            styleEl = document.createElement('style');
            styleEl.id = styleId;
            document.head.appendChild(styleEl);
        }
        // CSS string escaping: the name ends up inside content: "…"
        // eslint-disable-next-line no-control-regex
        const label = String(username).slice(0, 30).replace(/[\\"]/g, '\\$&').replace(/[\u0000-\u001f\u007f]/g, ' ');
        const css = `
            .${cls} { border-color: ${color}; }
            .${cls}::after { content: "${label}"; background: ${color}; }
            .${cls}-sel { background-color: ${color}40; }
        `;
        if (styleEl.textContent !== css) styleEl.textContent = css;
    };

    const handleChange = (newContent) => {
        // When collab is active, content changes come through Yjs observer
        // This handler is only called in non-collab mode
        if (!isCollabActiveRef.current) {
            setContent(newContent);
            setIsDirty(true);
            onContentChange(newContent);
        }
    };

    const handleSave = () => {
        // Always read from editor instance for the most current content
        const editor = editorRef.current;
        const currentContent = editor ? editor.getValue() : content;
        onSaveFile(currentContent);
        setIsDirty(false);
    };

    /** Puts an earlier version back as one edit: everyone in the file sees it, and Ctrl+Z undoes it. */
    const restoreVersion = (text) => {
        const editor = editorRef.current;
        editor.pushUndoStop();
        editor.executeEdits('history', [{ range: editor.getModel().getFullModelRange(), text }]);
        editor.pushUndoStop();
        handleSave();
    };

    const currentLanguage = languageOf(currentFile?.name);

    const canDebug = currentLanguage === 'python';
    const { asking, closeAsking } = useEditorBreakpoints({
        editor: isEditorMounted ? editorRef.current : null, monaco: monacoRef.current, path: currentFile?.path, enabled: canDebug, dbg
    });
    const saveCondition = (e) => {
        e.preventDefault();
        dbg.setCondition(currentFile.path, asking, new FormData(e.target).get('condition').trim());
        closeAsking();
        editorRef.current?.focus();
    };

    const handleEditorMount = (editor, monaco) => {
        editorRef.current = editor;
        monacoRef.current = monaco;
        setIsEditorMounted(true); // Trigger collab useEffect now that editor is ready

        // Keyboard shortcut for save
        editor.addCommand(
            monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS,
            handleSave
        );

        // --- "Explain this Code" Context Menu Action ---
        editor.addAction({
            id: 'ai-explain-code',
            label: '🤖 Explain this Code',
            keybindings: [
                monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.KeyE
            ],
            contextMenuGroupId: '9_ai',
            contextMenuOrder: 1,
            run: (ed) => {
                const selection = ed.getSelection();
                const selectedText = ed.getModel().getValueInRange(selection);
                if (selectedText && selectedText.trim()) {
                    if (window.__aiSidebar) {
                        window.__aiSidebar.addExplanation(selectedText, currentLanguage);
                    }
                } else {
                    const allContent = ed.getValue();
                    if (allContent.trim() && window.__aiSidebar) {
                        window.__aiSidebar.addExplanation(allContent, currentLanguage);
                    }
                }
            }
        });

        // --- "Debug this Code" Context Menu Action ---
        editor.addAction({
            id: 'ai-debug-code',
            label: '🐛 Debug this Code',
            contextMenuGroupId: '9_ai',
            contextMenuOrder: 2,
            run: (ed) => {
                const selection = ed.getSelection();
                const selectedText = ed.getModel().getValueInRange(selection);
                const code = selectedText && selectedText.trim() ? selectedText : ed.getValue();
                if (code.trim() && window.__aiSidebar) {
                    window.__aiSidebar.open();
                    window.__aiSidebar.addExplanation(code, currentLanguage);
                }
            }
        });

        // --- "Ask AI about this Code" Context Menu Action ---
        editor.addAction({
            id: 'ai-ask-about-code',
            label: '💬 Ask AI about this Code',
            contextMenuGroupId: '9_ai',
            contextMenuOrder: 3,
            run: () => {
                if (window.__aiSidebar) {
                    window.__aiSidebar.open();
                }
            }
        });

        // --- Register AI Autocomplete Provider ---
        try {
            aiCleanupRef.current = registerAIAutocomplete(editor, monaco, () => currentLanguage);
        } catch (err) {
            console.warn('AI autocomplete registration failed:', err);
        }
    };

    return (
        <div className="ide-window" style={{ flex: 2 }}>
            <div className="window-header">
                <h3>
                    <span className="window-title-icon">📝</span>
                    {currentFile?.name || 'No file selected'}
                    {isDirty && <span style={{ color: 'var(--gh-f48771)', marginLeft: '8px' }}>●</span>}
                    {isCollabActiveRef.current && (
                        <span className="collab-badge" title="Live collaboration active">
                            🔴 LIVE
                        </span>
                    )}
                    {collaborators.length > 0 && (
                        <span className="collab-avatars" aria-label={`Also editing: ${collaborators.map(c => c.username).join(', ')}`}>
                            {collaborators.slice(0, 5).map(c => (
                                <span
                                    key={c.socketId}
                                    className="collab-avatar"
                                    style={{ background: colorFor(c.userId || c.socketId) }}
                                    title={`${c.username} is editing this file`}
                                >
                                    {(c.username || '?').slice(0, 1).toUpperCase()}
                                </span>
                            ))}
                            {collaborators.length > 5 && <span className="collab-avatar more">+{collaborators.length - 5}</span>}
                        </span>
                    )}
                </h3>
                <div className="window-controls">
                    {/* Explain Code Button */}
                    {currentFile && (
                        <button
                            className="window-btn"
                            onClick={() => {
                                const editor = editorRef.current;
                                if (!editor) return;
                                const selection = editor.getSelection();
                                const selectedText = editor.getModel().getValueInRange(selection);
                                const code = selectedText && selectedText.trim() ? selectedText : editor.getValue();
                                if (code.trim() && window.__aiSidebar) {
                                    window.__aiSidebar.addExplanation(code, currentLanguage);
                                }
                            }}
                            title="Explain Code (Ctrl+Shift+E)"
                            style={{ fontSize: '14px' }}
                        >
                            🤖
                        </button>
                    )}
                    {currentFile && (
                        <button className="window-btn" onClick={() => setShowHistory(true)} title="Earlier versions of this file">🕘</button>
                    )}
                    <button
                        className="window-btn"
                        onClick={handleSave}
                        disabled={!isDirty}
                        title="Save (Ctrl+S)"
                    >
                        💾
                    </button>
                </div>
            </div>
            <div className="window-content" style={{ padding: 0, flexDirection: 'column' }}>
                {asking && (
                    <form className="dbg-condition" key={asking} onSubmit={saveCondition} onKeyDown={(e) => e.key === 'Escape' && closeAsking()}>
                        <label>
                            Stop at line {asking} only when
                            <input name="condition" autoFocus spellCheck={false} placeholder="i == 42 (empty: always)" defaultValue={dbg.breakpoints[currentFile?.path]?.find(p => p.line === asking)?.condition} />
                        </label>
                        <button className="btn-primary-ide">Save</button>
                        <button type="button" className="btn-secondary-ide" onClick={closeAsking}>Cancel</button>
                    </form>
                )}
                {currentFile ? (
                    <Editor
                        height="100%"
                        defaultLanguage={currentLanguage}
                        language={currentLanguage}
                        // Only set value when collab is NOT active (Yjs handles content otherwise)
                        {...(!isCollabActiveRef.current ? { value: content } : {})}
                        onChange={(value) => handleChange(value || '')}
                        theme={editorTheme}
                        options={{
                            minimap: { enabled: false },
                            fontSize: 13,
                            fontFamily: "'Consolas', 'Monaco', monospace",
                            lineHeight: 1.6,
                            tabSize: 4,
                            insertSpaces: true,
                            wordWrap: 'on',
                            automaticLayout: true,
                            scrollBeyondLastLine: false,
                            padding: { top: 12, bottom: 12 },
                            formatOnPaste: true,
                            formatOnType: true,
                            inlineSuggest: { enabled: true },
                            quickSuggestions: true
                        }}
                        onMount={handleEditorMount}
                    />
                ) : (
                    <div
                        style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            height: '100%',
                            color: 'var(--gh-999999)',
                            fontSize: '14px',
                            flexDirection: 'column',
                            gap: '10px'
                        }}
                    >
                        <span style={{ fontSize: '48px' }}>📂</span>
                        <span>Select a file from the explorer to start editing</span>
                    </div>
                )}
            </div>
            {showHistory && (
                <FileHistoryPanel
                    file={currentFile}
                    language={currentLanguage}
                    getCurrent={() => editorRef.current?.getValue() ?? content}
                    onRestore={restoreVersion}
                    onClose={() => setShowHistory(false)}
                />
            )}
        </div>
    );
};

export default CodeEditorWindow;
