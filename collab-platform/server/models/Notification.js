const mongoose = require('mongoose');
const Schema = mongoose.Schema;

const NotificationSchema = new Schema({
    user: {
        type: Schema.Types.ObjectId,
        ref: 'User',
        required: true
    },
    sender: {
        type: Schema.Types.ObjectId,
        ref: 'User'
    },
    message: {
        type: String,
        required: true
    },
    type: { 
        type: String, 
        default: 'info' // 'info', 'invite', 'join_request'
    },
    relatedId: {
        type: Schema.Types.ObjectId // Stores the Room ID or other links
    },
    // Where clicking the notification goes (a client route like "/friends" or "/battle/join/AB12CD")
    link: { type: String, default: '' },
    read: {
        type: Boolean,
        default: false
    },
    date: {
        type: Date,
        default: Date.now
    }
});

// The bell menu: one person's newest notifications
NotificationSchema.index({ user: 1, date: -1 });
// "Is there already an invite to this room?", and cleaning up after a deleted room
NotificationSchema.index({ relatedId: 1, user: 1, type: 1 });

module.exports = mongoose.model('Notification', NotificationSchema);