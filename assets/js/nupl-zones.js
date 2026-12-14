/* =====================================================================
   FAIXAS DE NUPL — fonte única de classificação
   ---------------------------------------------------------------------
   Usada pelo gráfico NUPL (assets/js/widgets/nupl.js) e pelo card
   "Psicologia de Ciclo × Mercado Real" (assets/js/widgets/cycle-psychology.js).
   As bordas abaixo reproduzem exatamente as séries de zona do
   dados/nupl.json (Checkonchain): ver tests/test-nupl-zones.mjs.
   ===================================================================== */
(function () {
  'use strict';

  var ZONES = [
    { key: 'euphoria',     min: 0.75,      label: 'Euforia/Ganância',       color: '#45a9f3' },
    { key: 'belief',       min: 0.50,      label: 'Crença/Negação',         color: '#48d7aa' },
    { key: 'optimism',     min: 0.25,      label: 'Otimismo',               color: '#f2a33b' },
    { key: 'hopeFear',     min: 0.075,     label: 'Esperança/Medo',         color: '#e8c14c' },
    { key: 'capitulation', min: -Infinity, label: 'Capitulação/Desespero',  color: '#f05b78' }
  ];

  // Faixa (banda) de um valor de NUPL. Única função de classificação.
  function zoneForValue(nupl) {
    for (var i = 0; i < ZONES.length; i += 1) {
      if (nupl >= ZONES[i].min) return ZONES[i];
    }
    return ZONES[ZONES.length - 1];
  }

  // NUPL efetivo em um índice: a série de zona mais profunda com valor finito.
  function latestNupl(payload, index) {
    if (!payload) return null;
    for (var i = ZONES.length - 1; i >= 0; i -= 1) {
      var series = payload[ZONES[i].key];
      if (Array.isArray(series) && Number.isFinite(series[index])) return series[index];
    }
    return null;
  }

  function zoneAt(payload, index) {
    var nupl = latestNupl(payload, index);
    return nupl === null ? null : zoneForValue(nupl);
  }

  function zoneByKey(key) {
    for (var i = 0; i < ZONES.length; i += 1) {
      if (ZONES[i].key === key) return ZONES[i];
    }
    return null;
  }

  var api = {
    zones: ZONES,
    zoneForValue: zoneForValue,
    zoneAt: zoneAt,
    zoneByKey: zoneByKey,
    latestNupl: latestNupl
  };

  window.BI_NUPL_ZONES = api;
  window.BI = window.BI || {};
  window.BI.nuplZones = api;
})();
