// routes/runs.js — the history of runs. In browser mode the IDE runs the code itself and reports here.
const express = require('express');
const router = express.Router();
const auth = require('../middleware/auth');
const limits = require('../middleware/limits');
const Run = require('../models/Run');
const File = require('../models/File');
const history = require('../utils/runHistory');
const { parseResults, FORMATS } = require('../utils/testResults');
const { isValidId, getProjectAccess, requireProjectAccess } = require('../utils/access');

const text = (value, max) => (typeof value === 'string' ? value.slice(-max) : '');
const number = (value) => (Number.isFinite(value) ? value : null);

router.get('/project/:projectId', auth, requireProjectAccess(req => req.params.projectId), async (req, res) => {
    res.json(await history.list(req.params.projectId));
});

router.get('/:runId', auth, async (req, res) => {
    const run = isValidId(req.params.runId) && await Run.findById(req.params.runId).populate('user', 'username').lean();
    if (!run) return res.status(404).json({ msg: 'Run not found' });
    if (!await getProjectAccess(run.project, req.user.id)) return res.status(403).json({ msg: 'You are not a member of this project' });
    res.json({ ...history.summary(run), output: run.output, tests: run.tests || null });
});

router.post('/', auth, limits.run, requireProjectAccess(req => req.body.projectId), async (req, res) => {
    const { projectId, kind, exitCode, durationMs, stopped, format } = req.body;
    if (!['project', 'file', 'tests'].includes(kind)) return res.status(400).json({ msg: 'Unknown kind of run' });

    let tests;
    if (kind === 'tests') {
        if (!FORMATS.includes(format)) return res.status(400).json({ msg: 'Unknown kind of test results' });
        const files = await File.find({ project: projectId, isFolder: { $ne: true } }).select('path').lean();
        tests = parseResults(format, typeof req.body.results === 'string' ? req.body.results : '', {
            files: files.map(f => f.path).filter(Boolean), root: text(req.body.root, 300)
        });
    }
    res.status(201).json(await history.record(req.app.get('socketio'), {
        projectId,
        userId: req.user.id,
        kind,
        tests,
        label: text(req.body.label, 200),
        target: text(req.body.target, 300),
        outcome: stopped ? 'stopped' : number(exitCode) === 0 ? 'ok' : 'failed',
        exitCode: number(exitCode),
        durationMs: Math.max(0, number(durationMs) || 0),
        output: text(req.body.output, history.MAX_OUTPUT * 2)
    }));
});

module.exports = router;
