// Sends a file's edits in small groups. Every keystroke is its own Yjs update; without this, holding
// a key down sends 30 messages a second to everyone in the file.
import * as Y from 'yjs';

export const createUpdateBatcher = (send, waitMs = 40) => {
    let updates = [];
    let timer = null;

    const flush = () => {
        clearTimeout(timer);
        timer = null;
        if (!updates.length) return;
        const merged = updates.length === 1 ? updates[0] : Y.mergeUpdates(updates);
        updates = [];
        send(merged);
    };

    return {
        /** Waits a moment for more. The wait doesn't start over, so constant typing still arrives. */
        add(update) {
            updates.push(update);
            timer ??= setTimeout(flush, waitMs);
        },
        /** Sends what is waiting now. Call it before closing the file or saving. */
        flush
    };
};
