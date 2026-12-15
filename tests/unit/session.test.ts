import { afterEach, describe, expect, it } from "vitest";
import { demoAdminIsEnabled } from "@/lib/auth/session";

const originalDemoSetting = process.env.ENABLE_DEMO_ADMIN;
const originalNodeEnvironment = process.env.NODE_ENV;
const mutableEnvironment = process.env as Record<string, string | undefined>;

afterEach(() => {
  if (originalDemoSetting === undefined) delete process.env.ENABLE_DEMO_ADMIN;
  else process.env.ENABLE_DEMO_ADMIN = originalDemoSetting;
  if (originalNodeEnvironment === undefined) delete mutableEnvironment.NODE_ENV;
  else mutableEnvironment.NODE_ENV = originalNodeEnvironment;
});

describe("instructor demo authentication", () => {
  it("defaults off", () => {
    delete process.env.ENABLE_DEMO_ADMIN;
    mutableEnvironment.NODE_ENV = "development";
    expect(demoAdminIsEnabled()).toBe(false);
  });

  it("stays disabled when explicitly disabled", () => {
    process.env.ENABLE_DEMO_ADMIN = "false";
    mutableEnvironment.NODE_ENV = "development";
    expect(demoAdminIsEnabled()).toBe(false);
  });

  it("does not enable itself for a production site name", () => {
    delete process.env.ENABLE_DEMO_ADMIN;
    mutableEnvironment.NODE_ENV = "production";
    process.env.SITE_NAME = "derivative-market";
    expect(demoAdminIsEnabled()).toBe(false);
  });

  it("accepts explicit instructor-demo enablement", () => {
    process.env.ENABLE_DEMO_ADMIN = "true";
    expect(demoAdminIsEnabled()).toBe(true);
  });
});
