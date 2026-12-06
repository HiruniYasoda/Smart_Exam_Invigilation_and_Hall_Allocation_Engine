
// import mongoose from 'mongoose';
const mongoose = require('mongoose');
const SubjectSchema = new mongoose.Schema({
  name: { type: String, required: true },
  code: { type: String, required: true },
  department: { type: String, required: true },
  faculty: { type: String },
  studentCount: { type: Number, required: true },
  repeaters: { type: Number, default: 0 },
  setterId: { type: mongoose.Schema.Types.ObjectId, ref: 'Lecturer' },
  assignedHall: { type: String }, 
  assignedSupervisor: { type: String }, 
  assignedInvigilator: { type: String } 
});

const ExamSchema = new mongoose.Schema({
  date: { type: String, required: true },
  startTime: { type: String, required: true },
  endTime: { type: String, required: true },
  subjects: [SubjectSchema],
  status: {
    type: String,
    enum: ['Open', 'Locked', 'Finished'],
    default: 'Open'
  }
}, {
  timestamps: true
});

ExamSchema.index({ date: 1, status: 1 });
ExamSchema.index({ 'subjects.department': 1 });

module.exports = mongoose.model('Exam', ExamSchema);
