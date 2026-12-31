// utils/runHistory.js — remembers how runs ended, for everyone in the project.
const Run = require('../models/Run');
const metrics = require('./metrics');

const KEEP = 100;               // runs per project
const MAX_OUTPUT = 32 * 1024;   // the end of the output is where the error is

const tail = (text) => (text.length <= MAX_OUTPUT ? text : `…\n${text.slice(-MAX_OUTPUT)}`);

const summary = (run) => ({
    id: String(run._id), kind: run.kind, label: run.label, target: run.target, outcome: run.outcome, exitCode: run.exitCode,
    durationMs: run.durationMs, at: run.at, by: run.user?.username || null,
    ...(run.tests && {
        passed: run.tests.filter(t => t.status === 'passed').length,
        failed: run.tests.filter(t => t.status === 'failed').length,
        skipped: run.tests.filter(t => t.status === 'skipped').length
    })
});

/** Saves a run and tells the project's open IDEs. Returns the summary. */
const record = async (io, { projectId, userId, output = '', ...run }) => {
    metrics.runs.inc({ kind: run.kind, outcome: run.outcome });
    const saved = await Run.create({ ...run, project: projectId, user: userId, output: tail(output) });
    const oldest = await Run.findOne({ project: projectId }).sort({ at: -1 }).skip(KEEP).select('at').lean();
    if (oldest) await Run.deleteMany({ project: projectId, at: { $lte: oldest.at } });

    await saved.populate('user', 'username');
    const result = summary(saved);
    if (io) io.to(`project:${projectId}`).emit('run-recorded', { projectId: String(projectId), userId: String(userId || ''), run: result });
    return result;
};

/** Newest first, without output. */
const list = async (projectId) => (await Run.find({ project: projectId })
    .select('-output -tests.message -tests.name -tests.suite -tests.file -tests.line')
    .sort({ at: -1 }).limit(KEEP).populate('user', 'username').lean()).map(summary);

module.exports = { record, list, summary, KEEP, MAX_OUTPUT };
