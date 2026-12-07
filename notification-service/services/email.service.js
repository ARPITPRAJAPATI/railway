const sgMail = require('@sendgrid/mail');
const logger = require('../config/logger');
const { config } = require('../config');

if (config.SENDGRID_API_KEY && config.SENDGRID_API_KEY.startsWith('SG.')) {
    sgMail.setApiKey(config.SENDGRID_API_KEY);
}

class EmailService {
    constructor() {
        this.from = config.MAIL_SEND || 'no-reply@railway.com';
    }

    async sendEmail(msg) {
        try {
            await sgMail.send(msg);
            logger.info(`Email successfully delivered to ${msg.to} (Subject: "${msg.subject}")`);
            return { success: true };
        } catch (error) {
            logger.error(`Failed to send email to ${msg.to}:`, error?.response?.body || error.message);
            throw error;
        }
    }

    async sendOtpEmail(email, otp, ttlMinutes = 5) {
        const msg = {
            to: email,
            from: this.from,
            subject: 'IRCTC - Verification OTP',
            text: `Your OTP is: ${otp}. It is valid for ${ttlMinutes} minutes.`,
            html: `
                <div style="font-family: Arial, sans-serif; max-width: 500px; margin: auto; padding: 20px; border: 1px solid #e0e0e0; border-radius: 8px;">
                    <h2 style="color: #0b3b60; text-align: center;">IRCTC Account Verification</h2>
                    <p>Hello,</p>
                    <p>Your One-Time Password (OTP) for registration/verification is:</p>
                    <div style="text-align: center; margin: 24px 0;">
                        <span style="font-size: 32px; font-weight: bold; letter-spacing: 6px; color: #d32f2f; background: #fbe9e7; padding: 10px 20px; border-radius: 6px; display: inline-block;">
                            ${otp}
                        </span>
                    </div>
                    <p style="color: #666; font-size: 13px;">This OTP is valid for ${ttlMinutes} minutes. Do not share this code with anyone.</p>
                </div>
            `,
        };

        return this.sendEmail(msg);
    }

    async sendWelcomeEmail(email, firstName) {
        const msg = {
            to: email,
            from: this.from,
            subject: 'IRCTC - Email Verification Successful',
            text: `Hello ${firstName || 'User'}, your email has been successfully verified. Welcome to IRCTC!`,
            html: `
                <div style="font-family: Arial, sans-serif; max-width: 500px; margin: auto; padding: 20px; border: 1px solid #e0e0e0; border-radius: 8px;">
                    <h2 style="color: #0b3b60; text-align: center;">IRCTC Welcome</h2>
                    <p>Hello ${firstName || 'User'},</p>
                    <p>Congratulations! Your email has been verified and your IRCTC account has been created successfully.</p>
                    <p style="color: #666; font-size: 13px;">If you did not create this account, please contact IRCTC support immediately.</p>
                </div>
            `,
        };

        return this.sendEmail(msg);
    }

    async sendBookingConfirmedEmail(data) {
        const {
            email,
            firstName,
            bookingId,
            trainNumber,
            trainName,
            fromStationName,
            toStationName,
            departureDate,
            seats = [],
            passengers = [],
            totalAmount,
        } = data;

        const seatNumbers = seats.map(s => `#${s.seatNumber} (${s.seatType})`).join(', ') || 'N/A';
        const passengerRows = passengers
            .map(p => `<li>${p.name} (${p.age}, ${p.gender})</li>`)
            .join('');
        const routeText = fromStationName && toStationName ? `${fromStationName} -> ${toStationName}` : 'Full Route';
        const formattedDate = departureDate ? new Date(departureDate).toDateString() : 'Scheduled Date';

        const msg = {
            to: email,
            from: this.from,
            subject: `IRCTC - Booking Confirmed (${trainNumber || ''} #${bookingId.slice(0, 8)})`,
            text: `Hello ${firstName || 'Traveller'}, your booking ${bookingId} on ${trainNumber || ''} ${trainName || ''} (${routeText}) on ${formattedDate} is CONFIRMED. Seats: ${seatNumbers}. Total Paid: INR ${totalAmount}.`,
            html: `
                <div style="font-family: Arial, sans-serif; max-width: 560px; margin: auto; padding: 20px; border: 1px solid #e0e0e0; border-radius: 8px;">
                    <h2 style="color: #1b5e20; text-align: center;">IRCTC Booking Confirmed</h2>
                    <p>Hello ${firstName || 'Traveller'},</p>
                    <p>Your ticket booking has been <strong>confirmed</strong>.</p>
                    <table style="width: 100%; border-collapse: collapse; margin: 16px 0; font-size: 14px;">
                        <tr><td style="padding: 6px 0; color: #666;">Booking ID:</td><td><strong>${bookingId}</strong></td></tr>
                        <tr><td style="padding: 6px 0; color: #666;">Train:</td><td><strong>${trainNumber || ''} ${trainName || ''}</strong></td></tr>
                        <tr><td style="padding: 6px 0; color: #666;">Route:</td><td>${routeText}</td></tr>
                        <tr><td style="padding: 6px 0; color: #666;">Departure:</td><td>${formattedDate}</td></tr>
                        <tr><td style="padding: 6px 0; color: #666;">Seats:</td><td>${seatNumbers}</td></tr>
                        <tr><td style="padding: 6px 0; color: #666;">Total Amount:</td><td><strong>INR ${totalAmount}</strong></td></tr>
                    </table>
                    ${passengerRows ? `<p style="margin-bottom: 4px;"><strong>Passengers:</strong></p><ul style="margin-top: 4px;">${passengerRows}</ul>` : ''}
                    <p style="color: #666; font-size: 13px;">Have a safe and pleasant journey!</p>
                </div>
            `,
        };

        return this.sendEmail(msg);
    }

    async sendBookingCancelledEmail(data) {
        const { email, firstName, bookingId, reason, refundAmount = 0 } = data;
        const refundNote = refundAmount > 0
            ? `A refund of INR ${refundAmount} has been initiated and will reflect in your account shortly.`
            : 'No refund is applicable for this unpaid/unconfirmed booking.';

        const msg = {
            to: email,
            from: this.from,
            subject: `IRCTC - Booking Cancelled (#${bookingId.slice(0, 8)})`,
            text: `Hello ${firstName || 'Traveller'}, your booking ${bookingId} has been cancelled (${reason || 'cancelled'}). ${refundNote}`,
            html: `
                <div style="font-family: Arial, sans-serif; max-width: 560px; margin: auto; padding: 20px; border: 1px solid #e0e0e0; border-radius: 8px;">
                    <h2 style="color: #b71c1c; text-align: center;">IRCTC Booking Cancelled</h2>
                    <p>Hello ${firstName || 'Traveller'},</p>
                    <p>Your booking <strong>${bookingId}</strong> has been cancelled.</p>
                    <p><strong>Reason:</strong> ${reason || 'user_cancelled'}</p>
                    <p>${refundNote}</p>
                </div>
            `,
        };

        return this.sendEmail(msg);
    }

    async sendBookingFailedEmail(data) {
        const { email, firstName, bookingId, reason } = data;
        const msg = {
            to: email,
            from: this.from,
            subject: `IRCTC - Booking Failed (#${bookingId.slice(0, 8)})`,
            text: `Hello ${firstName || 'Traveller'}, your booking ${bookingId} could not be completed (${reason || 'payment_or_timeout'}). Any held seats have been released.`,
            html: `
                <div style="font-family: Arial, sans-serif; max-width: 560px; margin: auto; padding: 20px; border: 1px solid #e0e0e0; border-radius: 8px;">
                    <h2 style="color: #e65100; text-align: center;">IRCTC Booking Failed</h2>
                    <p>Hello ${firstName || 'Traveller'},</p>
                    <p>Unfortunately, your booking <strong>${bookingId}</strong> could not be completed.</p>
                    <p><strong>Reason:</strong> ${reason || 'payment_or_timeout'}</p>
                    <p style="color: #666; font-size: 13px;">Any temporarily locked seats have been released. Please try booking again.</p>
                </div>
            `,
        };

        return this.sendEmail(msg);
    }
}

module.exports = new EmailService();
