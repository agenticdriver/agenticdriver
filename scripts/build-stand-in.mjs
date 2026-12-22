// Builds native/stand-in into the binary that is committed and published. The build is
// reproducible, so `--check` proves that the committed binary is this source. Needs Go;
// the exact toolchain is downloaded by Go itself.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const source = fileURLToPath(new URL("../native/stand-in/", import.meta.url));
const committed = fileURLToPath(
  new URL("../native/stand-in-linux-x64", import.meta.url),
);
const build = (output) =>
  execFileSync(
    "go",
    [
      ...["build", "-trimpath", "-buildvcs=false"],
      ...["-ldflags=-s -w -buildid=", "-o", output, "."],
    ],
    {
      cwd: source,
      stdio: "inherit",
      env: {
        ...process.env,
        CGO_ENABLED: "0",
        GOOS: "linux",
        GOARCH: "amd64",
        GOAMD64: "v1",
        GOFLAGS: "",
        GOEXPERIMENT: "",
        GOWORK: "off",
        GOTOOLCHAIN: "go1.26.4",
      },
    },
  );
if (process.argv.includes("--check")) {
  const directory = mkdtempSync(join(tmpdir(), "stand-in-"));
  try {
    const output = join(directory, "stand-in");
    build(output);
    if (!readFileSync(output).equals(readFileSync(committed)))
      throw new Error(
        "native/stand-in-linux-x64 is not built from native/stand-in. Run node scripts/build-stand-in.mjs.",
      );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
} else build(committed);
