const Exam = require('../models/Exam');
const Hall = require('../models/Hall');
const AssignmentRequest = require('../models/AssignmentRequest');
const { hasTimeOverlap } = require('../utils/timeUtils');
const { buildPagination } = require('../middlewares/validateRequest');

// Escape special regex characters for safe case-insensitive matching
function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Extract only whitelisted exam fields and subject properties from request body
function pickExamPayload(body = {}, allowStatus = false) {
  const payload = {
    date: String(body.date || '').trim(),
    startTime: String(body.startTime || '').trim(),
    endTime: String(body.endTime || '').trim(),
    subjects: Array.isArray(body.subjects)
      ? body.subjects.map(s => ({
          name: String(s.name || '').trim(),
          code: String(s.code || '').trim().toUpperCase(),
          department: String(s.department || '').trim(),
          faculty: s.faculty ? String(s.faculty).trim() : undefined,
          studentCount: Number(s.studentCount) || 0,
          repeaters: Number(s.repeaters) || 0,
          setterId: s.setterId || undefined,
          assignedHall: s.assignedHall ? String(s.assignedHall).trim() : '',
          assignedSupervisor: s.assignedSupervisor || '',
          assignedInvigilator: s.assignedInvigilator || ''
        }))
      : []
  };
  if (allowStatus && body.status) {
    payload.status = body.status;
  }
  return payload;
}

// Sync updated exam metadata to existing assignments and clean up any removed subjects
async function syncExamSubjectsWithAssignments(exam) {
  const activeCodes = new Set((exam.subjects || []).map(s => s.code));
  const existingAssignments = await AssignmentRequest.find({ examId: exam._id }).lean();

  for (const existing of existingAssignments) {
    if (!activeCodes.has(existing.subjectCode)) {
      await Promise.all([
        AssignmentRequest.deleteOne({ _id: existing._id }),
        Hall.updateMany(
          { 'bookings.examId': exam._id, 'bookings.subject': existing.subjectCode },
          { $pull: { bookings: { examId: exam._id, subject: existing.subjectCode } } }
        )
      ]);
    }
  }

  for (const subject of exam.subjects || []) {
    await AssignmentRequest.updateMany(
      { examId: exam._id, subjectCode: subject.code },
      {
        $set: {
          date: exam.date,
          startTime: exam.startTime,
          endTime: exam.endTime,
          subjectName: subject.name,
          department: subject.department,
          studentCount: (subject.studentCount || 0) + (subject.repeaters || 0)
        }
      }
    );
  }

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
}

// Create a new exam session with validated, whitelisted subjects
exports.createExamSession = async (req, res) => {
  try {
    const payload = pickExamPayload(req.body, false);
    const exam = await Exam.create(payload);
    res.status(201).json({ message: 'Exam session created successfully.', exam });
  } catch (error) {
    res.status(500).json({ message: 'Failed to create exam.', error: error.message });
  }
};

// Retrieve exam sessions with optional ?page=&limit= pagination
exports.getAllExamSessions = async (req, res) => {
  try {
    const pagination = buildPagination(req.query);
    if (pagination) {
      const [data, total] = await Promise.all([
        Exam.find().sort({ date: 1, startTime: 1 }).skip(pagination.skip).limit(pagination.limit),
        Exam.countDocuments()
      ]);
      return res.status(200).json({ success: true, data, page: pagination.page, limit: pagination.limit, total });
    }
    const exams = await Exam.find().sort({ date: 1, startTime: 1 });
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
        hasTimeOverlap(startTime, endTime, booking.startTime, booking.endTime)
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

// Update an exam session and sync subject/schedule changes onto related assignments and hall bookings
exports.updateExamSession = async (req, res) => {
  try {
    const payload = pickExamPayload(req.body, true);
    const exam = await Exam.findByIdAndUpdate(req.params.id, payload, { new: true, runValidators: true });
    if (!exam) return res.status(404).json({ message: 'Exam not found.' });

    await syncExamSubjectsWithAssignments(exam);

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
