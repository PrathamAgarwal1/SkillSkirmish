import { useEffect, useRef, useState } from 'react';

/**
 * Shows breakpoints next to the line numbers, and the line where the program is paused.
 * Click there (or press F9) to set one, right-click for a condition.
 * Returns the line whose condition is being edited, or null.
 */
export default function useEditorBreakpoints({ editor, monaco, path, enabled, dbg }) {
    const [asking, setAsking] = useState(null);
    const now = useRef({});
    now.current = { path, dbg };

    // Clicks and keys
    useEffect(() => {
        if (!editor || !enabled) return undefined;
        editor.updateOptions({ glyphMargin: true });
        const { GUTTER_GLYPH_MARGIN, GUTTER_LINE_NUMBERS } = monaco.editor.MouseTargetType;
        const line = () => editor.getPosition()?.lineNumber || 1;
        const toggle = (at) => now.current.dbg.toggle(now.current.path, at);
        const off = [
            editor.onMouseDown((e) => {
                if (![GUTTER_GLYPH_MARGIN, GUTTER_LINE_NUMBERS].includes(e.target.type)) return;
                if (e.event.rightButton) setAsking(e.target.position.lineNumber);
                else if (e.event.leftButton) toggle(e.target.position.lineNumber);
            }),
            editor.addAction({ id: 'toggle-breakpoint', label: '🐞 Set or remove a breakpoint', keybindings: [monaco.KeyCode.F9], contextMenuGroupId: '8_debug', contextMenuOrder: 1, run: () => toggle(line()) }),
            editor.addAction({ id: 'conditional-breakpoint', label: '🐞 Breakpoint with a condition…', keybindings: [monaco.KeyMod.Shift | monaco.KeyCode.F9], contextMenuGroupId: '8_debug', contextMenuOrder: 2, run: () => setAsking(line()) })
        ];
        return () => { off.forEach(o => o.dispose()); editor.updateOptions({ glyphMargin: false }); };
    }, [editor, monaco, enabled]);

    // Breakpoints move along with the code, also when somebody else edits
    useEffect(() => {
        if (!editor || !enabled) return undefined;
        let lineCount = editor.getModel().getLineCount();
        const watching = editor.onDidChangeModelContent((e) => {
            if (!e.isFlush) now.current.dbg.edited(now.current.path, e.changes, lineCount);
            lineCount = editor.getModel().getLineCount();
        });
        return () => watching.dispose();
    }, [editor, enabled]);

    // The dots. Drawn again after the text was replaced, which removes them.
    const points = dbg.breakpoints[path];
    useEffect(() => {
        if (!editor || !enabled) return undefined;
        const drawn = editor.createDecorationsCollection();
        const draw = () => drawn.set((points || []).map(({ line, condition }) => ({
            range: new monaco.Range(line, 1, line, 1),
            options: { glyphMarginClassName: `dbg-glyph${condition ? ' conditional' : ''}`, glyphMarginHoverMessage: { value: condition ? `Stops when \`${condition.replace(/`/g, '')}\`` : 'Breakpoint' } }
        })));
        draw();
        const replaced = editor.onDidChangeModelContent(() => draw());
        return () => { replaced.dispose(); drawn.clear(); };
    }, [editor, monaco, enabled, points]);

    // The line where the program is, and the value of a variable under the mouse
    const { session, selected } = dbg;
    const frame = session?.status === 'paused' ? session.frames[selected] : null;
    const crashed = session?.reason === 'error';
    useEffect(() => {
        if (!editor || !frame) return undefined;
        const hover = monaco.languages.registerHoverProvider('python', {
            provideHover: (model, position) => {
                const word = model === editor.getModel() && model.getWordAtPosition(position);
                const value = word && frame.path === now.current.path && frame.vars.find(v => v.name === word.word);
                return value ? { contents: [{ value: `\`\`\`python\n${value.name} = ${value.text}\n\`\`\`\n${value.type}` }] } : null;
            }
        });
        const drawn = editor.createDecorationsCollection(frame.path === path
            ? [{ range: new monaco.Range(frame.line, 1, frame.line, 1), options: { isWholeLine: true, className: `dbg-line${crashed ? ' crashed' : ''}` } }]
            : []);
        return () => { hover.dispose(); drawn.clear(); };
    }, [editor, monaco, frame, crashed, path]);

    return { asking, closeAsking: () => setAsking(null) };
}
