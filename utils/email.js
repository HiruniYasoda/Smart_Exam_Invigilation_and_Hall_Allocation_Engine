let nodemailer = null;
try {
  nodemailer = require('nodemailer');
} catch (e) {
  // Gracefully skip mail transport if nodemailer is unavailable
}

// Create a reusable SMTP transporter when credentials are configured
function createTransporter() {
  if (!nodemailer || !process.env.EMAIL_USER || !process.env.EMAIL_PASS) {
    return null;
  }
  return nodemailer.createTransport({
    service: 'Gmail',
    auth: {
      user: process.env.EMAIL_USER,
      pass: process.env.EMAIL_PASS
    }
  });
}

// Send a plain-text email message
exports.sendEmail = async (to, subject, text) => {
  const transporter = createTransporter();
  if (!transporter) {
    console.warn(`[MAIL SKIPPED] SMTP not configured. Would send "${subject}" to ${to}`);
    return;
  }

  const mailOptions = {
    from: process.env.EMAIL_USER,
    to,
    subject,
    text
  };

  await transporter.sendMail(mailOptions);
};

// Send a password reset link email to a user
exports.sendPasswordResetEmail = async (to, username, resetLink) => {
  const subject = 'Password Reset Request';
  const text = `Hello ${username},\n\nUse the link below to reset your password (expires in 15 minutes):\n${resetLink}\n\nIf you did not request this, you can safely ignore this email.`;
  await exports.sendEmail(to, subject, text);
};

// Send a confirmation email after password reset completes
exports.sendNewPasswordEmail = async (to, username) => {
  const subject = 'Password Reset Confirmation';
  const text = `Hello ${username},\n\nYour password has been reset successfully. If you did not perform this change, please contact an administrator immediately.`;
  await exports.sendEmail(to, subject, text);
};
