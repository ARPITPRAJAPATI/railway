const asyncHandler = require("../utils/asyncHandler");
const { BadRequestError, UnauthorizedError } = require("../utils/error");
const authService = require("../services/auth.service");
const { config } = require("../config");
const getDeviceFingerprint = require("../utils/deviceFingerprint");



const isProd = config.NODE_ENV === 'production';

const cookieOptions = (maxAge) => ({
    httpOnly: true,
    secure: isProd,
    sameSite: isProd ? 'strict' : 'lax',
    maxAge,
});

// 1. Ensure sendOTP is properly closed:
exports.sendOTP = asyncHandler(async (req, res, next) => {
    const { firstName, lastName, email, password, confirmPassword } = req.body;
    if (!firstName || !lastName || !email || !password || !confirmPassword) {
        throw new BadRequestError("All fields are required");
    }
    if (password !== confirmPassword) {
        throw new BadRequestError("password mismatch");
    }
    const { otpSessionId } = await authService.sendOTP(firstName, lastName, email, password);
    res.cookie("otp_session", otpSessionId, cookieOptions(config.OTP_TTL * 1000)).status(200).json({
        success: true,
        message: "OTP sent Successfully"
    });
});
exports.verifyOTP = asyncHandler(async (req, res, next) => {
    const otpSessionId = req.cookies?.otp_session || req.body?.otpSessionId;
    const { otp } = req.body;

    if (!otpSessionId || !otp) {
        throw new BadRequestError("OTP and session ID are required");
    }
    const user = await authService.verifyOTP(otp, otpSessionId);

    res.clearCookie("otp_session");

    return res.status(200).json({
        success: true,
        message: "User Registered Successfully",
        data: user
    });
});
// login

exports.login = asyncHandler(async (req, res) => {
    const { email, password } = req.body;
    if (!email || !password) {
        throw new BadRequestError("All fields are required");
    }
    const deviceId = getDeviceFingerprint(req);
    const { accessToken, refreshToken, loggedInUser } = await authService.login(email, password, deviceId);
    res.cookie("accessToken", accessToken, cookieOptions(config.ACCESS_TOKEN_EXP_SEC * 1000))
    res.cookie("refreshToken", refreshToken, cookieOptions(config.REFRESH_TOKEN_EXP_SEC * 1000)).status(200).json({
        success: true,
        message: "User Logged In Successfully",
        loggedInUser
    })
})
//rotate
exports.rotateRefreshToken = asyncHandler(async (req, res) => {
    const refreshToken = req.cookies.refreshToken;
    if (!refreshToken) {
        throw new UnauthorizedError("Refresh Token not valid");
    }
    const deviceId = getDeviceFingerprint(req);
    const { newAccessToken, newRefreshToken } = await authService.rotateRefreshToken(refreshToken, deviceId);
    res.cookie("accessToken", newAccessToken, cookieOptions(config.ACCESS_TOKEN_EXP_SEC * 1000))
    res.cookie("refreshToken", newRefreshToken, cookieOptions(config.REFRESH_TOKEN_EXP_SEC * 1000))
    res.status(200).json({
        success: true,
        message: "Refresh Token Rotated Successfully",
    })
})
exports.verifyGoogleIdToken = asyncHandler(async (req, res) => {
    const { idToken } = req.body;
    if (!idToken) {
        throw new BadRequestError("invalid token");
    }
    const deviceId = getDeviceFingerprint(req);
    const { accessToken, refreshToken, loggedInUser } = await authService.verifyGoogleIdToken(idToken, deviceId);

    res.cookie("accessToken", accessToken, cookieOptions(config.ACCESS_TOKEN_EXP_SEC * 1000));
    res.cookie("refreshToken", refreshToken, cookieOptions(config.REFRESH_TOKEN_EXP_SEC * 1000));
    res.status(200).json({
        success: true,
        message: "User Logged In Successfully",
        loggedInUser
    });
});

exports.logout = asyncHandler(async (req, res) => {
    const clearOpts = {
        httpOnly: true,
        secure: isProd,
        sameSite: isProd ? 'strict' : 'lax',
    };
    res.clearCookie("accessToken", clearOpts);
    res.clearCookie("refreshToken", clearOpts);
    res.status(200).json({
        success: true,
        message: "Logged out successfully",
    });
});
