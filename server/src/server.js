import dotenv from "dotenv";
dotenv.config();

import { validateAuthConfig } from "./config/authConfig.js";

validateAuthConfig();

const { default: app } = await import("./app.js");
const { connectDB } = await import("./config/db.js");
const {
  recoverPendingTrustScanJobs,
  startTrustScanRecoveryScheduler
} = await import("./services/trustscan/trustScanWorker.js");

const PORT = process.env.PORT || 5000;

// Never accept traffic until required secrets are present and MongoDB is ready.
await connectDB();
await recoverPendingTrustScanJobs();
startTrustScanRecoveryScheduler();

app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});
