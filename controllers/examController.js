const Exam = require('../models/Exam');
const Hall = require('../models/Hall');
const AssignmentRequest = require('../models/AssignmentRequest');

// Escape special regex characters for safe case-insensitive matching
function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Create a new exam session with subjects
exports.createExamSession = async (req, res) => {
  try {
    const exam = await Exam.create(req.body);
    res.status(201).json({ message: 'Exam session created successfully.', exam });
  } catch (error) {
    res.status(500).json({ message: 'Failed to create exam.', error: error.message });
  }
};

// Retrieve all exam sessions
exports.getAllExamSessions = async (req, res) => {
  try {
    const exams = await Exam.find();
    res.status(200).json(exams);
  } catch (error) {
    res.status(500).json({ message: 'Failed to fetch exams.', error: error.message });
  }
};

// Retrieve exams matching the logged-in user's department (case-insensitive)
exports.getExamsByDepartment = async (req, res) => {
  try {
    const department = (req.user.department || '').trim();
    if (!department) {
      return res.status(200).json({ exams: [], message: 'No department assigned to user profile.' });
    }

    const deptRegex = new RegExp(`^${escapeRegex(department)}$`, 'i');
    const exams = await Exam.find({ 'subjects.department': deptRegex });

    if (exams.length === 0) {
      return res.status(200).json({ exams: [], message: `No exams found for department: ${department}` });
    }

    const normalizedDept = department.toLowerCase();
    const examData = [];
    exams.forEach(exam => {
      exam.subjects.forEach(subject => {
        if ((subject.department || '').trim().toLowerCase() === normalizedDept) {
          examData.push({
            date: exam.date,
            startTime: exam.startTime,
            endTime: exam.endTime,
            subject: subject.name,
            code: subject.code,
            degreeProgram: subject.department,
            totalCount: (subject.studentCount || 0) + (subject.repeaters || 0)
          });
        }
      });
    });

    res.status(200).json({ exams: examData });
  } catch (error) {
    res.status(500).json({ message: 'Failed to fetch exams.', error: error.message });
  }
};

// Find halls free of time conflicts that satisfy the required student capacity
exports.getAvailableHallsAsButtons = async (req, res) => {
  try {
    const { date, startTime, endTime, requiredCount } = req.query;
    const minCap = parseInt(requiredCount, 10) || 0;
    const halls = await Hall.find();

    const availableHalls = halls.filter(hall => {
      const hasConflict = hall.bookings?.some(booking =>
        booking.date === date &&
        !(endTime <= booking.startTime || startTime >= booking.endTime)
      );
      return !hasConflict && hall.capacity >= minCap;
    });

    if (availableHalls.length === 0) {
      return res.status(200).json({ halls: [], message: 'No halls available for the selected time and student count.' });
    }

    res.status(200).json({ halls: availableHalls });
  } catch (error) {
    res.status(500).json({ message: 'Failed to load available halls.', error: error.message });
  }
};

// Update an exam session and sync schedule times onto related assignments and hall bookings
exports.updateExamSession = async (req, res) => {
  try {
    const exam = await Exam.findByIdAndUpdate(req.params.id, req.body, { new: true, runValidators: true });
    if (!exam) return res.status(404).json({ message: 'Exam not found.' });

    await AssignmentRequest.updateMany(
      { examId: exam._id },
      { $set: { date: exam.date, startTime: exam.startTime, endTime: exam.endTime } }
    );

    await Hall.updateMany(
      { 'bookings.examId': exam._id },
      {
        $set: {
          'bookings.$[b].date': exam.date,
          'bookings.$[b].startTime': exam.startTime,
          'bookings.$[b].endTime': exam.endTime
        }
      },
      { arrayFilters: [{ 'b.examId': exam._id }] }
    );

    res.status(200).json({ message: 'Exam updated successfully.', exam });
  } catch (error) {
    res.status(500).json({ message: 'Failed to update exam.', error: error.message });
  }
};

// Delete an exam session and clean up its assignment requests and hall bookings
exports.deleteExamSession = async (req, res) => {
  try {
    const exam = await Exam.findByIdAndDelete(req.params.id);
    if (!exam) return res.status(404).json({ message: 'Exam not found.' });

    await Promise.all([
      AssignmentRequest.deleteMany({ examId: exam._id }),
      Hall.updateMany(
        { 'bookings.examId': exam._id },
        { $pull: { bookings: { examId: exam._id } } }
      )
    ]);

    res.status(200).json({ message: 'Exam deleted successfully.' });
  } catch (error) {
    res.status(500).json({ message: 'Failed to delete exam.', error: error.message });
  }
};
