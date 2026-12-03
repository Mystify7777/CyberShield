import mongoose from "mongoose";

const trustScanJobSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true
    },
    url: {
      type: String,
      required: true
    },
    normalizedDomain: {
      type: String,
      required: true,
      index: true
    },
    status: {
      type: String,
      enum: ["queued", "running", "completed", "failed"],
      default: "queued",
      index: true
    },
    attempts: {
      type: Number,
      default: 0,
      min: 0
    },
    nextAttemptAt: {
      type: Date,
      default: null,
      index: true
    },
    leaseToken: {
      type: String,
      default: null,
      select: false
    },
    startedAt: {
      type: Date,
      default: null
    },
    completedAt: {
      type: Date,
      default: null
    },
    error: {
      type: String,
      default: null
    }
  },
  { timestamps: true }
);

trustScanJobSchema.index(
  { userId: 1, normalizedDomain: 1 },
  {
    unique: true,
    partialFilterExpression: {
      status: { $in: ["queued", "running"] }
    }
  }
);

export default mongoose.model("TrustScanJob", trustScanJobSchema);
