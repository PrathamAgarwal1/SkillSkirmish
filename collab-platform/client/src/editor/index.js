// The code editor, served from our own site instead of a CDN. Always import it from here: it is what
// makes a page download the editor, so keep it out of code that every page loads.
import Editor, { DiffEditor, loader } from '@monaco-editor/react';
import * as monaco from 'monaco-editor';
import EditorWorker from 'monaco-editor/esm/vs/editor/editor.worker?worker';
import JsonWorker from 'monaco-editor/esm/vs/language/json/json.worker?worker';
import CssWorker from 'monaco-editor/esm/vs/language/css/css.worker?worker';
import HtmlWorker from 'monaco-editor/esm/vs/language/html/html.worker?worker';
import TsWorker from 'monaco-editor/esm/vs/language/typescript/ts.worker?worker';
import { attachEditor } from './theme';

// The editor's language services run in background workers (bundled by Vite)
self.MonacoEnvironment = {
    getWorker(_, label) {
        if (label === 'json') return new JsonWorker();
        if (['css', 'scss', 'less'].includes(label)) return new CssWorker();
        if (['html', 'handlebars', 'razor'].includes(label)) return new HtmlWorker();
        if (['typescript', 'javascript'].includes(label)) return new TsWorker();
        return new EditorWorker();
    }
};
loader.config({ monaco });
attachEditor(monaco);

export { DiffEditor, monaco };
export default Editor;
