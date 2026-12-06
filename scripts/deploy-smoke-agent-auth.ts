export interface AgentAuthExpectationInput {
  expectedState: string | undefined;
  expectedMode: string | undefined;
  actualEnabled: string | null;
  actualMode: string | null;
}

export interface AgentAuthExpectationResult {
  name: "agent-auth-gate" | "agent-auth-mode";
  status: "PASS" | "FAIL" | "SKIP";
  detail: string;
}

export function checkAgentAuthExpectation(
  input: AgentAuthExpectationInput,
): AgentAuthExpectationResult[] {
  const { expectedState, expectedMode, actualEnabled, actualMode } = input;

  if (expectedState !== "enabled" && expectedState !== "disabled") {
    return [{
      name: "agent-auth-gate",
      status: "FAIL",
      detail: "specify --expect-agent-auth enabled|disabled",
    }];
  }

  const expectedEnabled = expectedState === "enabled" ? "true" : "false";
  const results: AgentAuthExpectationResult[] = [];

  if (actualEnabled === expectedEnabled) {
    results.push({
      name: "agent-auth-gate",
      status: "PASS",
      detail: `expected ${expectedState}; running service matches`,
    });
  } else {
    results.push({
      name: "agent-auth-gate",
      status: "FAIL",
      detail: `expected ${expectedState} (FREEAI_AGENT_AUTH_ENABLED=${expectedEnabled}); running service is ${actualEnabled ?? "unavailable"}`,
    });
  }

  if (expectedState === "disabled") {
    results.push({
      name: "agent-auth-mode",
      status: "SKIP",
      detail: "mode expectation only applies when the agent-auth gate is enabled",
    });
    return results;
  }

  if (!expectedMode) {
    results.push({
      name: "agent-auth-mode",
      status: "FAIL",
      detail: "specify --expect-agent-auth-mode when --expect-agent-auth is enabled",
    });
  } else if (actualMode === expectedMode) {
    results.push({
      name: "agent-auth-mode",
      status: "PASS",
      detail: `expected mode ${expectedMode}; running service matches`,
    });
  } else {
    results.push({
      name: "agent-auth-mode",
      status: "FAIL",
      detail: `expected mode ${expectedMode}; running service is ${actualMode ?? "unavailable"}`,
    });
  }

  return results;
}
