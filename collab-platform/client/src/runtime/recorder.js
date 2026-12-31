// runtime/recorder.js — in browser mode the code runs in this tab, so the tab reports how it went.
import axios from 'axios';

const MAX_LINES = 2000;
const MAX_OUTPUT = 64 * 1024;     // the server keeps the end
const MAX_RESULTS = 800 * 1024;   // it accepts requests up to 1 MB

/** Collects the output of one run. finish() sends it to the project's run history, once. */
export const startRecording = ({ projectId, ...run }) => {
    const startedAt = Date.now();
    const lines = [];
    let sent = false;
    return {
        add(line) {
            lines.push(line);
            if (lines.length > MAX_LINES) lines.shift();
        },
        /** `results`: what a test program wrote, to be read by the server. */
        finish({ exitCode = null, stopped = false, results } = {}) {
            if (sent) return;
            sent = true;
            axios.post('/api/runs', { projectId, ...run, results: results?.length > MAX_RESULTS ? '' : results, exitCode, stopped, durationMs: Date.now() - startedAt, output: lines.join('\n').slice(-MAX_OUTPUT) })
                .catch(() => {}); // history is a convenience: never disturb the run for it
        }
    };
};
