import { describe, it } from "node:test";
import assert from "node:assert/strict";
import Panel from "./risk-engine-panel.js";

describe("classificação visual espelha o estado do motor", () => {
  const cases = [
    [35, "SEGURO", "safe", "SEGURO"],
    [8, "SEGURO", "safe", "SEGURO"],
    [35, "ATENCAO", "attention", "ATENÇÃO"],
    [3, "CRITICO", "critical", "CRÍTICO"],
    [99, "LIQUIDACAO", "critical", "POSSÍVEL LIQUIDAÇÃO"],
    [null, "LIQUIDACAO_INATINGIVEL", "unavailable", "INATINGÍVEL"],
  ];
  for (const [value, state, key, label] of cases) {
    it(state + " → " + label, () => {
      assert.deepEqual(Panel.classifyLiquidationDistance(value, state), { key, label });
    });
  }
  it("estado ausente usa apresentação indisponível", () => {
    assert.deepEqual(Panel.classifyLiquidationDistance(null, null),
      { key: "unavailable", label: "INDISPONÍVEL" });
  });
});
