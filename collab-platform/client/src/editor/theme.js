// The editor's colours follow the Appearance page, but the editor itself (4 MB) is only downloaded on
// pages that use it. This small file sits in between: it remembers the theme until the editor is there.
let monaco = null;
let current = null; // { theme, active }

const applyTheme = () => {
    if (!monaco || !current) return;
    monaco.editor.defineTheme('skirmish-custom', current.theme);
    if (current.active) monaco.editor.setTheme('skirmish-custom');
};

export const setEditorTheme = (theme, active) => {
    current = { theme, active };
    applyTheme();
};

/** Called by ./index.js when the editor has loaded. */
export const attachEditor = (instance) => {
    monaco = instance;
    applyTheme();
};
