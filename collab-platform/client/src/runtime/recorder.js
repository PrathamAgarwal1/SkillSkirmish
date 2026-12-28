// runtime/recorder.js — in browser mode the code runs in this tab, so the tab reports how it went.
import axios from 'axios';

const MAX_LINES = 2000;

/** Collects the output of one run. finish() sends it to the project's run history, once. */
export const startRecording = ({ projectId, kind, label, target }) => {
    const startedAt = Date.now();
    const lines = [];
    let sent = false;
    return {
        add(line) {
            lines.push(line);
            if (lines.length > MAX_LINES) lines.shift();
        },
        finish({ exitCode = null, stopped = false } = {}) {
            if (sent) return;
            sent = true;
            axios.post('/api/runs', { projectId, kind, label, target, exitCode, stopped, durationMs: Date.now() - startedAt, output: lines.join('\n') })
                .catch(() => {}); // history is a convenience: never disturb the run for it
        }
    };
};
