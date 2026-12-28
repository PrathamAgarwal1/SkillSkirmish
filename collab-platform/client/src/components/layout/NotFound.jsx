import React from 'react';
import { Link, useLocation } from 'react-router-dom';

const NotFound = () => (
    <div className="ui-page">
        <h2>There is no page here</h2>
        <p><code>{useLocation().pathname}</code> doesn't exist, or it has moved.</p>
        <Link className="btn btn-primary" to="/">Go to the start page</Link>
    </div>
);

export default NotFound;
