import multer from "multer";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { logErrorMock } = vi.hoisted(() => ({
  logErrorMock: vi.fn()
}));

vi.mock("../../src/utils/logger.js", () => ({
  logError: logErrorMock
}));

const { errorHandler } = await import("../../src/middlewares/errorMiddleware.js");

const createResponse = () => {
  const res = {
    status: vi.fn(),
    json: vi.fn()
  };
  res.status.mockReturnValue(res);
  return res;
};

describe("errorHandler", () => {
  beforeEach(() => {
    logErrorMock.mockClear();
  });
  it("masks unexpected 5xx details and logs only safe metadata", () => {
    const req = { method: "GET", originalUrl: "/api/test" };
    const res = createResponse();
    const err = new Error("MongoServerSelectionError: mongodb://user:secret@example");

    errorHandler(err, req, res, vi.fn());

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({
      success: false,
      message: "Internal server error",
      code: "INTERNAL_SERVER_ERROR"
    });
    expect(JSON.stringify(res.json.mock.calls[0][0])).not.toContain("mongodb://");
    expect(logErrorMock).toHaveBeenCalledWith("HTTP", "Unhandled request error", {
      method: "GET",
      path: "/api/test",
      errorName: "Error"
    });
    expect(JSON.stringify(logErrorMock.mock.calls[0])).not.toContain("secret");
  });

  it("returns a stable safe response for malformed JSON", () => {
    const res = createResponse();

    errorHandler({
      status: 400,
      type: "entity.parse.failed",
      message: "Unexpected token } in JSON",
      body: '{"secret":"value"}'
    }, { method: "POST", originalUrl: "/api/test" }, res, vi.fn());

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({
      success: false,
      message: "Invalid JSON payload",
      code: "INVALID_JSON"
    });
  });

  it("returns a stable safe response for oversized JSON bodies", () => {
    const res = createResponse();

    errorHandler({
      status: 413,
      type: "entity.too.large",
      message: "request entity too large"
    }, { method: "POST", originalUrl: "/api/system/client-errors" }, res, vi.fn());

    expect(res.status).toHaveBeenCalledWith(413);
    expect(res.json).toHaveBeenCalledWith({
      success: false,
      message: "Request body too large",
      code: "PAYLOAD_TOO_LARGE"
    });
    expect(logErrorMock).not.toHaveBeenCalled();
  });

  it("maps a real Multer file-size error to HTTP 413", () => {
    const res = createResponse();
    const err = new multer.MulterError("LIMIT_FILE_SIZE");

    errorHandler(err, {
      method: "POST",
      originalUrl: "/api/upload"
    }, res, vi.fn());

    expect(res.status).toHaveBeenCalledWith(413);
    expect(res.json).toHaveBeenCalledWith({
      success: false,
      message: expect.stringMatching(/^File too large\. Maximum allowed size is \d+MB\.$/),
      code: "FILE_TOO_LARGE"
    });
    expect(logErrorMock).not.toHaveBeenCalled();
  });

  it("preserves known safe upload errors", () => {
    const res = createResponse();

    errorHandler({
      statusCode: 400,
      code: "INVALID_FILE_TYPE",
      message: "Internal parser details"
    }, { method: "POST", originalUrl: "/api/upload" }, res, vi.fn());

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({
      success: false,
      message: "Invalid file type",
      code: "INVALID_FILE_TYPE"
    });
    expect(logErrorMock).not.toHaveBeenCalled();
  });

  it("uses 500 rather than Express's default status for unknown errors", () => {
    const res = createResponse();

    errorHandler(new Error("failure"), {
      method: "GET",
      originalUrl: "/api/test"
    }, res, vi.fn());

    expect(res.status).toHaveBeenCalledWith(500);
  });
});
