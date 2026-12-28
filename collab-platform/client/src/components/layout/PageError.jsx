import React from 'react';

/** Shows a way out when a page can't be shown, instead of an empty screen. */
export default class PageError extends React.Component {
    state = { error: null };

    static getDerivedStateFromError(error) {
        return { error };
    }

    componentDidCatch(error) {
        console.error('This page failed:', error);
    }

    // Going to another page is a fresh start
    componentDidUpdate(previous) {
        if (previous.page !== this.props.page && this.state.error) this.setState({ error: null });
    }

    render() {
        if (!this.state.error) return this.props.children;
        return (
            <div className="ui-page" role="alert">
                <h2>This page could not be shown</h2>
                <p>Your saved work is safe. Check your connection and try again.</p>
                <button className="btn btn-primary" onClick={() => window.location.reload()}>Try again</button>
            </div>
        );
    }
}
