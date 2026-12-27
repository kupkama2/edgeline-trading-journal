import { inspectBundle } from "../server/intake-bundle";

// Never log manifest contents, paths, identifiers, provider replies or validation errors.
try {
  if (process.argv.length !== 3) throw Error();
  const report = inspectBundle(process.argv[2]);
  console.log(JSON.stringify(report, null, 2));
  if (report.invalid || report.missingParents || report.lateParents || report.missingImages ||
      report.overLimit || report.noContent || report.withoutBaseline || !report.comparable) process.exitCode = 1;
} catch {
  console.error("Expected one readable local bundle directory with events.jsonl.");
  process.exitCode = 2;
}
