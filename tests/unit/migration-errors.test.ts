import { describe, expect, it } from "vitest";
import { classifyMigrationError } from "../../scripts/migrate-errors";

const withCode = (code: string, message = "x") => Object.assign(new Error(message), { code });

describe("classifyMigrationError", () => {
  it.each(["ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "EHOSTUNREACH", "ENETUNREACH", "EAI_AGAIN", "53300", "57P03"])(
    "treats %s as an outage (build continues, first request migrates)", (code) => {
      expect(classifyMigrationError(withCode(code))).toBe("outage");
    },
  );

  it("treats node-postgres' own connect timeout and dropped connections as outages", () => {
    expect(classifyMigrationError(new Error("Connection terminated due to connection timeout"))).toBe("outage");
    expect(classifyMigrationError(new Error("Connection terminated unexpectedly"))).toBe("outage");
  });

  it.each(["55P03", "40P01"])("retries %s once", (code) => {
    expect(classifyMigrationError(withCode(code))).toBe("retry");
  });

  it.each([
    ["28P01", "password authentication failed"],
    ["3D000", "database does not exist"],
    ["ENOTFOUND", "getaddrinfo ENOTFOUND"],
    ["XX000", "Tenant or user not found"],
    ["42P07", "relation already exists"],
  ])("fails the build on %s (%s)", (code, message) => {
    expect(classifyMigrationError(withCode(code, message))).toBe("fail");
  });

  it("fails on anything unrecognised", () => {
    expect(classifyMigrationError(new Error("syntax error"))).toBe("fail");
    expect(classifyMigrationError("weird")).toBe("fail");
  });
});
