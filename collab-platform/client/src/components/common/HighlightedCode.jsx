import React, { lazy, Suspense } from 'react';

// Colouring code needs a grammar for every language (more than 1 MB), so it is downloaded with the
// first piece of code somebody sees. Until then the code is there, just without colours.
const Highlighter = lazy(async () => {
    const [{ Prism }, { oneDark }] = await Promise.all([
        import('react-syntax-highlighter'),
        import('react-syntax-highlighter/dist/esm/styles/prism')
    ]);
    return { default: (props) => <Prism style={oneDark} {...props} /> };
});

const HighlightedCode = ({ children, ...props }) => (
    <Suspense fallback={<pre style={{ ...props.customStyle, whiteSpace: 'pre-wrap' }}><code>{children}</code></pre>}>
        <Highlighter {...props}>{children}</Highlighter>
    </Suspense>
);

export default HighlightedCode;
