// utils/projectData.js — everything in the database that belongs to a project, for deleting it.
const OWNED = ['File', 'FileVersion', 'Run'];

const deleteProjectData = (projectIds) => Promise.all(
    OWNED.map(name => require(`../models/${name}`).deleteMany({ project: { $in: projectIds } }))
);

module.exports = { deleteProjectData };
