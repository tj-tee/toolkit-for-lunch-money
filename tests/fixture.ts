import { existsSync } from "node:fs";
import { resolve } from "node:path";

const FIXTURES = resolve(process.cwd(), "tests", "fixtures");

/**
 * Absolute path to a file in `tests/fixtures/`.
 *
 * The fixtures are real (redacted) Amazon and Walmart pages: order numbers,
 * card last-four digits and purchases. They are gitignored and never pushed.
 * Without the folder, a suite that reads them is skipped (exit 0, with a
 * note). With the folder present, a missing file still fails loudly, so a
 * suite can never pass by silently reading nothing.
 */
export function fixture(name: string): string {
  if (!existsSync(FIXTURES)) {
    console.log("skip: tests/fixtures/ is not present (private captures, gitignored)");
    process.exit(0);
  }
  const path = resolve(FIXTURES, name);
  if (!existsSync(path)) {
    throw new Error(`Missing fixture: tests/fixtures/${name}`);
  }
  return path;
}
