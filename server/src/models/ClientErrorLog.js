import mongoose from "mongoose";

const clientErrorLogSchema = new mongoose.Schema(
  {
    message: { type: String, required: true, maxlength: 2000 },
    stack: { type: String, maxlength: 10000 },
    componentStack: { type: String, maxlength: 10000 },
    source: { type: String, enum: ["UI", "API"], default: "UI" },
    path: { type: String, maxlength: 512 },
    method: { type: String, maxlength: 16, uppercase: true },
    statusCode: { type: Number, min: 100, max: 599 },
    userAgent: { type: String, maxlength: 512 },
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: undefined
    },
    identityType: {
      type: String,
      enum: ["authenticated", "anonymous"],
      required: true,
      default: "anonymous"
    }
  },
  { timestamps: true }
);

clientErrorLogSchema.index(
  { createdAt: 1 },
  { expireAfterSeconds: 30 * 24 * 60 * 60 }
);

const ClientErrorLog = mongoose.model("ClientErrorLog", clientErrorLogSchema);

export default ClientErrorLog;
