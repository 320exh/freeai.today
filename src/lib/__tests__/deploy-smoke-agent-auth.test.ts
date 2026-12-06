import { describe, expect, it } from "vitest";
import { checkAgentAuthExpectation } from "../../../scripts/deploy-smoke-agent-auth";

describe("deployment smoke agent-auth expectation", () => {
  it("passes when enabled broker-rs256 matches the requested expectation", () => {
    expect(checkAgentAuthExpectation({
      expectedState: "enabled",
      expectedMode: "broker-rs256",
      actualEnabled: "true",
      actualMode: "broker-rs256",
    })).toEqual([
      {
        name: "agent-auth-gate",
        status: "PASS",
        detail: "expected enabled; running service matches",
      },
      {
        name: "agent-auth-mode",
        status: "PASS",
        detail: "expected mode broker-rs256; running service matches",
      },
    ]);
  });

  it("passes when the gate is expected and configured disabled", () => {
    expect(checkAgentAuthExpectation({
      expectedState: "disabled",
      expectedMode: undefined,
      actualEnabled: "false",
      actualMode: "broker-rs256",
    })).toEqual([
      {
        name: "agent-auth-gate",
        status: "PASS",
        detail: "expected disabled; running service matches",
      },
      {
        name: "agent-auth-mode",
        status: "SKIP",
        detail: "mode expectation only applies when the agent-auth gate is enabled",
      },
    ]);
  });

  it("fails when the running gate differs from the expected enabled state", () => {
    const results = checkAgentAuthExpectation({
      expectedState: "enabled",
      expectedMode: "broker-rs256",
      actualEnabled: "false",
      actualMode: "broker-rs256",
    });

    expect(results.map(({ name, status }) => [name, status])).toEqual([
      ["agent-auth-gate", "FAIL"],
      ["agent-auth-mode", "PASS"],
    ]);
  });

  it("fails when the running gate differs from the expected disabled state", () => {
    const results = checkAgentAuthExpectation({
      expectedState: "disabled",
      expectedMode: undefined,
      actualEnabled: "true",
      actualMode: "broker-rs256",
    });

    expect(results.map(({ name, status }) => [name, status])).toEqual([
      ["agent-auth-gate", "FAIL"],
      ["agent-auth-mode", "SKIP"],
    ]);
  });

  it("fails when the enabled gate's running mode differs from the expectation", () => {
    const results = checkAgentAuthExpectation({
      expectedState: "enabled",
      expectedMode: "broker-rs256",
      actualEnabled: "true",
      actualMode: "auth0",
    });

    expect(results.map(({ name, status }) => [name, status])).toEqual([
      ["agent-auth-gate", "PASS"],
      ["agent-auth-mode", "FAIL"],
    ]);
  });

  it("fails closed when the caller omits an expectation or enabled mode", () => {
    expect(checkAgentAuthExpectation({
      expectedState: undefined,
      expectedMode: undefined,
      actualEnabled: "false",
      actualMode: null,
    })).toEqual([{
      name: "agent-auth-gate",
      status: "FAIL",
      detail: "specify --expect-agent-auth enabled|disabled",
    }]);

    const missingMode = checkAgentAuthExpectation({
      expectedState: "enabled",
      expectedMode: undefined,
      actualEnabled: "true",
      actualMode: "broker-rs256",
    });
    expect(missingMode.map(({ name, status }) => [name, status])).toEqual([
      ["agent-auth-gate", "PASS"],
      ["agent-auth-mode", "FAIL"],
    ]);
  });
});
