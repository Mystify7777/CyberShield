import express from "express";
import cookieParser from "cookie-parser";
import jwt from "jsonwebtoken";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  userFindOne: vi.fn(),
  userFindById: vi.fn(),
  userFindByIdAndUpdate: vi.fn(),
  userCreate: vi.fn(),
  bcryptHash: vi.fn(),
  bcryptCompare: vi.fn(),
  sendEmail: vi.fn(),
  addXP: vi.fn(),
  addCoins: vi.fn()
}));

vi.mock("../../src/models/User.js", () => ({
  default: {
    findOne: mocks.userFindOne,
    findById: mocks.userFindById,
    findByIdAndUpdate: mocks.userFindByIdAndUpdate,
    create: mocks.userCreate
  }
}));

vi.mock("bcryptjs", () => ({
  default: {
    hash: mocks.bcryptHash,
    compare: mocks.bcryptCompare
  }
}));

vi.mock("../../src/utils/sendEmail.js", () => ({
  sendEmail: mocks.sendEmail
}));

vi.mock("../../src/utils/gamification.js", () => ({
  addXP: mocks.addXP
}));

vi.mock("../../src/utils/economy.js", () => ({
  addCoins: mocks.addCoins
}));

import authRoutes from "../../src/routes/authRoutes.js";

const createApp = () => {
  const app = express();
  app.use(express.json());
  app.use(cookieParser());
  app.use("/api/auth", authRoutes);
  return app;
};

describe("Auth Routes", () => {
  const app = createApp();

  beforeEach(() => {
    vi.clearAllMocks();

    process.env.JWT_SECRET = "test-jwt-secret";
    process.env.JWT_REFRESH_SECRET = "test-refresh-secret";
    process.env.JWT_ISSUER = "cybershield";
    process.env.OTP_HASH_SECRET = "test-otp-secret";
    process.env.JWT_EXPIRES_IN = "15m";
    process.env.JWT_REFRESH_EXPIRES_IN = "7d";

    mocks.bcryptHash.mockResolvedValue("hashed-password");
    mocks.bcryptCompare.mockResolvedValue(true);
    mocks.sendEmail.mockResolvedValue(undefined);
    mocks.addXP.mockResolvedValue(undefined);
    mocks.addCoins.mockResolvedValue(undefined);
  });

  afterEach(() => {
    delete process.env.OTP_HASH_SECRET;
    delete process.env.JWT_SECRET;
    delete process.env.JWT_REFRESH_SECRET;
    delete process.env.JWT_ISSUER;
    delete process.env.JWT_EXPIRES_IN;
    delete process.env.JWT_REFRESH_EXPIRES_IN;
  });

  it("registers a new user and dispatches verification email", async () => {
    mocks.userFindOne.mockResolvedValue(null);
    mocks.userCreate.mockResolvedValue({
      _id: "user_1",
      name: "Alex",
      email: "alex@example.com",
      role: "USER",
      isVerified: false
    });

    const res = await request(app)
      .post("/api/auth/register")
      .send({
        name: "Alex",
        email: "alex@example.com",
        password: "secret123"
      });

    expect(res.status).toBe(201);
    expect(res.body.success).toBe(true);
    expect(res.body.data).toMatchObject({
      _id: "user_1",
      name: "Alex",
      email: "alex@example.com",
      role: "USER",
      isVerified: false
    });
    expect(mocks.sendEmail).toHaveBeenCalledTimes(1);
    expect(mocks.userCreate).toHaveBeenCalledTimes(1);
    expect(mocks.userCreate.mock.calls[0][0].verificationOTP).toMatch(/^[a-f0-9]{64}$/);
  });

  it("rejects plaintext OTP values stored in the database", async () => {
    const save = vi.fn().mockResolvedValue(undefined);
    mocks.userFindOne.mockResolvedValue({
      _id: "user_otp_plaintext",
      email: "otp@example.com",
      verificationOTP: "123456",
      otpExpires: new Date(Date.now() + 60_000),
      failedOtpAttempts: 0,
      save
    });

    const res = await request(app)
      .post("/api/auth/verify-otp")
      .send({
        email: "otp@example.com",
        otp: "123456"
      });

    expect(res.status).toBe(400);
    expect(res.body.message).toBe("Invalid or expired OTP");
    expect(save).toHaveBeenCalledTimes(1);
    expect(mocks.userFindOne.mock.results.length).toBe(1);
  });

  it("uses a dedicated OTP secret and does not fall back to JWT_SECRET", async () => {
    const originalSecret = process.env.OTP_HASH_SECRET;
    try {
      delete process.env.OTP_HASH_SECRET;

      mocks.userFindOne.mockResolvedValue(null);

      const res = await request(app)
        .post("/api/auth/register")
        .send({
          name: "Alex",
          email: "alex@example.com",
          password: "secret123"
        });

      expect(res.status).toBe(500);
      expect(res.body.message).toBe("Authentication service unavailable");
    } finally {
      if (originalSecret === undefined) {
        delete process.env.OTP_HASH_SECRET;
      } else {
        process.env.OTP_HASH_SECRET = originalSecret;
      }
    }
  });

  it("logs in a verified user and returns a token", async () => {
    const save = vi.fn().mockResolvedValue(undefined);
    const sessionUser = {
      _id: "user_2",
      name: "Sam",
      email: "sam@example.com",
      role: "USER",
      isVerified: true,
      isSuspended: false,
      xp: 10,
      level: 1,
      streak: 1,
      coins: 55,
      dailyCoins: 0,
      badges: [],
      alias: "",
      bio: "",
      refreshTokenVersion: 0,
      lastActive: null,
      save
    };

    mocks.userFindOne.mockResolvedValue({
      _id: "user_2",
      email: "sam@example.com",
      password: "hashed-password",
      isVerified: true,
      isSuspended: false,
      lastActive: null,
      streak: 0,
      save
    });

    mocks.userFindById.mockResolvedValue(sessionUser);
    mocks.userFindByIdAndUpdate.mockImplementation(async (_id, update) => {
      sessionUser.refreshTokenVersion += update.$inc.refreshTokenVersion;
      return sessionUser;
    });

    const res = await request(app)
      .post("/api/auth/login")
      .send({
        email: "sam@example.com",
        password: "secret123"
      });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data).toMatchObject({
      user: {
        _id: "user_2",
        name: "Sam",
        email: "sam@example.com",
        role: "USER"
      }
    });
    expect(typeof res.body.data.accessToken).toBe("string");
    expect(jwt.decode(res.body.data.accessToken)).toMatchObject({
      id: "user_2",
      tokenType: "access",
      iss: "cybershield"
    });
    expect(res.headers["set-cookie"]?.join(";") || "").toContain("cybershield_refresh_token=");
    expect(res.headers["set-cookie"]?.join(";") || "").toContain("HttpOnly");
    expect(res.headers["set-cookie"]?.join(";") || "").toContain("Path=/api/auth");
    expect(mocks.bcryptCompare).toHaveBeenCalledWith("secret123", "hashed-password");
    expect(mocks.addXP).toHaveBeenCalledTimes(1);
    expect(mocks.addCoins).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("rotates the refresh cookie and returns a new access token", async () => {
    const sessionUser = {
      _id: "user_3",
      name: "Rita",
      email: "rita@example.com",
      role: "USER",
      isVerified: true,
      isSuspended: false,
      xp: 0,
      level: 1,
      streak: 0,
      coins: 50,
      dailyCoins: 0,
      badges: [],
      alias: "",
      bio: "",
      refreshTokenVersion: 0,
      save: vi.fn().mockResolvedValue(undefined)
    };

    const loginUser = {
      ...sessionUser,
      password: "hashed-password",
      lastActive: new Date()
    };
    mocks.userFindOne.mockResolvedValue(loginUser);
    mocks.userFindById.mockResolvedValue(sessionUser);
    mocks.userFindByIdAndUpdate.mockImplementation(async (_id, update) => {
      sessionUser.refreshTokenVersion += update.$inc.refreshTokenVersion;
      return sessionUser;
    });

    const loginResponse = await request(app)
      .post("/api/auth/login")
      .send({
        email: "rita@example.com",
        password: "secret123"
      });

    expect(loginResponse.status).toBe(200);
    const refreshCookie = loginResponse.headers["set-cookie"]?.[0];
    expect(refreshCookie).toContain("cybershield_refresh_token=");
    const refreshToken = decodeURIComponent(refreshCookie.split(";")[0].split("=")[1]);
    expect(jwt.decode(refreshToken)).toMatchObject({
      id: "user_3",
      version: 1,
      tokenType: "refresh",
      iss: "cybershield"
    });

    expect(refreshToken).toBeTruthy();
    expect(sessionUser.refreshTokenVersion).toBe(1);

    const refreshResponse = await request(app)
      .post("/api/auth/refresh")
      .set("Cookie", refreshCookie);

    expect(refreshResponse.status).toBe(200);
    expect(refreshResponse.body.success).toBe(true);
    expect(typeof refreshResponse.body.data.accessToken).toBe("string");
    expect(jwt.decode(refreshResponse.body.data.accessToken)).toMatchObject({
      id: "user_3",
      tokenType: "access",
      iss: "cybershield"
    });
    expect(refreshResponse.headers["set-cookie"]?.[0]).toContain("cybershield_refresh_token=");
    expect(refreshResponse.headers["set-cookie"]?.[0]).toContain("HttpOnly");
    expect(refreshResponse.headers["set-cookie"]?.[0]).toContain("Path=/api/auth");
    expect(refreshResponse.body.data.user).toMatchObject({
      _id: "user_3",
      email: "rita@example.com"
    });
    expect(sessionUser.refreshTokenVersion).toBe(2);
    expect(mocks.userFindByIdAndUpdate).toHaveBeenCalledTimes(2);
  });

  it("clears the refresh cookie on logout", async () => {
    const sessionUser = {
      _id: "user_4",
      name: "Lee",
      email: "lee@example.com",
      role: "USER",
      isVerified: true,
      isSuspended: false,
      xp: 0,
      level: 1,
      streak: 0,
      coins: 50,
      dailyCoins: 0,
      badges: [],
      alias: "",
      bio: "",
      refreshTokenVersion: 0,
      save: vi.fn().mockResolvedValue(undefined)
    };

    mocks.userFindOne.mockResolvedValue({
      ...sessionUser,
      password: "hashed-password",
      lastActive: new Date()
    });
    mocks.userFindById.mockResolvedValue(sessionUser);
    mocks.userFindByIdAndUpdate.mockImplementation(async (_id, update) => {
      sessionUser.refreshTokenVersion += update.$inc.refreshTokenVersion;
      return sessionUser;
    });

    const loginResponse = await request(app)
      .post("/api/auth/login")
      .send({
        email: "lee@example.com",
        password: "secret123"
      });

    const refreshCookie = loginResponse.headers["set-cookie"]?.[0];
    expect(sessionUser.refreshTokenVersion).toBe(1);

    const logoutResponse = await request(app)
      .post("/api/auth/logout")
      .set("Cookie", refreshCookie);

    expect(logoutResponse.status).toBe(200);
    expect(logoutResponse.body.data.loggedOut).toBe(true);
    expect(logoutResponse.headers["set-cookie"]?.[0]).toContain("Expires=");
    expect(mocks.userFindByIdAndUpdate).toHaveBeenCalledTimes(2);
  });
});
