// utils/languages.js — the editor's name for a file's language.
const LANGUAGES = {
    js: 'javascript', jsx: 'javascript', mjs: 'javascript', cjs: 'javascript', ts: 'typescript', tsx: 'typescript',
    py: 'python', java: 'java', c: 'c', h: 'c', cpp: 'cpp', hpp: 'cpp', cs: 'csharp', rb: 'ruby', go: 'go', rs: 'rust', php: 'php',
    html: 'html', css: 'css', scss: 'scss', less: 'less', json: 'json', xml: 'xml', sql: 'sql',
    sh: 'shell', bash: 'shell', md: 'markdown', yml: 'yaml', yaml: 'yaml'
};

export const languageOf = (filename = '') => LANGUAGES[filename.split('.').pop().toLowerCase()] || 'plaintext';
