// Pages are downloaded when somebody opens them.
import { lazy } from 'react';

const RELOADED = 'ss-reloaded-for';

/**
 * Like React.lazy, for a page's import(). After a new version goes live, a tab that is still open asks
 * for files that no longer exist. Loading the page again once fixes that; if it doesn't, the error shows.
 */
export const lazyPage = (load) => lazy(async () => {
    try {
        const page = await load();
        sessionStorage.removeItem(RELOADED);
        return page;
    } catch (err) {
        if (sessionStorage.getItem(RELOADED) === window.location.href) throw err;
        sessionStorage.setItem(RELOADED, window.location.href);
        window.location.reload();
        return new Promise(() => {}); // the reload takes over
    }
});
