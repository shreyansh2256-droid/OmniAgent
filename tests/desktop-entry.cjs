const { app } = require("electron");
if (!process.env.OMNI_TEST_DATA)
  throw new Error("An isolated test profile is required.");
app.setPath("userData", process.env.OMNI_TEST_DATA);
app.setPath("documents", process.env.OMNI_TEST_DATA);
import("../dist-electron/electron/main.js");
