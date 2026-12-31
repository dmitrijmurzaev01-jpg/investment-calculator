'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

function loadCoreFromIndexHtml() {
  const indexPath = path.join(__dirname, '..', 'index.html');
  const html = fs.readFileSync(indexPath, 'utf8');
  const match = html.match(/\/\/ === BEGIN: FINANCE_CORE ===([\s\S]*?)\/\/ === END: FINANCE_CORE ===/);
  if (!match) {
    throw new Error('Не найден блок FINANCE_CORE в index.html');
  }
  const sandbox = {};
  vm.runInNewContext(`${match[1]}\nthis.__exports = { CONFIG, FinanceCore };`, sandbox);
  return sandbox.__exports;
}

const { CONFIG, FinanceCore } = loadCoreFromIndexHtml();

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

function assertClose(actual, expected, tolerance, label) {
  const diff = Math.abs(actual - expected);
  if (!Number.isFinite(actual) || !Number.isFinite(expected) || diff > tolerance) {
    throw new Error(`${label}: получено ${actual}, ожидалось ${expected}, расхождение ${diff} > ${tolerance}`);
  }
}

function checkNominalBalanceIdentity(result, label, tolerance = 1e-4) {
  const s = result.summary;
  const reconstructed =
    s.ownContributionsNominal +
    s.taxDeductionsNominal +
    s.grossProfitNoFeeNominal -
    s.grossFeeLossNominal -
    s.taxPaidNominal;
  assertClose(s.finalCapitalNominal, reconstructed, tolerance, `${label} (тождество баланса в номинале)`);
}

function extractMetrics(result) {
  return {
    finalCapitalNominal: result.summary.finalCapitalNominal,
    finalCapitalReal: result.summary.finalCapitalReal,
    ownContributionsNominal: result.summary.ownContributionsNominal,
    ownContributionsReal: result.summary.ownContributionsReal,
    taxDeductionsNominal: result.summary.taxDeductionsNominal,
    taxDeductionsReal: result.summary.taxDeductionsReal,
    pendingDeductionsNominal: result.summary.pendingDeductionsNominal,
    grossProfitNoFeeNominal: result.summary.grossProfitNoFeeNominal,
    grossFeeLossNominal: result.summary.grossFeeLossNominal,
    taxPaidNominal: result.summary.taxPaidNominal,
    paperBalanceNominal: result.summary.paperBalanceNominal,
    netFeeDragNominal: result.noFeeComparison.netFeeDragNominal,
    taxShieldNominal: result.noFeeComparison.taxShieldNominal,
    depositFinalNominal: result.depositBenchmark.finalNominal,
    depositFinalReal: result.depositBenchmark.finalReal,
    depositTotalTaxNominal: result.depositBenchmark.totalTaxNominal,
    monthlyRentReal: result.monthlyRentReal
  };
}

const SCENARIOS = {
  baseline_broker_15y: {
    startCapital: 100000,
    monthlyContribution: 15000,
    indexContributions: true,
    years: 15,
    nominalReturn: 0.14,
    inflationRate: 0.07,
    annualFee: 0.008,
    taxMode: 'broker',
    useIis3Deduction: true
  },
  zero_distortions_10y: {
    startCapital: 100000,
    monthlyContribution: 15000,
    indexContributions: false,
    years: 10,
    nominalReturn: 0.12,
    inflationRate: 0.0,
    annualFee: 0.0,
    taxMode: 'broker',
    useIis3Deduction: false
  },
  zero_real_return_15y: {
    startCapital: 100000,
    monthlyContribution: 15000,
    indexContributions: true,
    years: 15,
    nominalReturn: 0.07,
    inflationRate: 0.07,
    annualFee: 0.0,
    taxMode: 'broker',
    useIis3Deduction: false
  },
  ldv_2y_early: {
    startCapital: 100000,
    monthlyContribution: 15000,
    indexContributions: true,
    years: 2,
    nominalReturn: 0.14,
    inflationRate: 0.07,
    annualFee: 0.008,
    taxMode: 'ldv',
    useIis3Deduction: false
  },
  ldv_5y_qualified: {
    startCapital: 100000,
    monthlyContribution: 15000,
    indexContributions: true,
    years: 5,
    nominalReturn: 0.14,
    inflationRate: 0.07,
    annualFee: 0.008,
    taxMode: 'ldv',
    useIis3Deduction: false
  },
  iis3_2y_early: {
    startCapital: 100000,
    monthlyContribution: 15000,
    indexContributions: true,
    years: 2,
    nominalReturn: 0.14,
    inflationRate: 0.07,
    annualFee: 0.008,
    taxMode: 'iis3',
    useIis3Deduction: true
  },
  iis3_5y_qualified: {
    startCapital: 100000,
    monthlyContribution: 15000,
    indexContributions: true,
    years: 5,
    nominalReturn: 0.14,
    inflationRate: 0.07,
    annualFee: 0.008,
    taxMode: 'iis3',
    useIis3Deduction: true
  },
  iis3_35y_over_30m_cap: {
    startCapital: 100000,
    monthlyContribution: 100000,
    indexContributions: true,
    years: 35,
    nominalReturn: 0.22,
    inflationRate: 0.07,
    annualFee: 0.008,
    taxMode: 'iis3',
    useIis3Deduction: true
  }
};

// Режим экспорта JSON для автоматической сверки из verify_independent.py
if (process.argv.includes('--json')) {
  const payload = {};
  for (const [key, input] of Object.entries(SCENARIOS)) {
    payload[key] = extractMetrics(FinanceCore.buildComparison(input, CONFIG));
  }
  process.stdout.write(JSON.stringify(payload, null, 2));
  process.exit(0);
}

const tests = [
  {
    id: 1,
    name: 'Базовый сценарий и схождение декомпозиции (< 1 ₽)',
    run() {
      const res = FinanceCore.buildComparison(SCENARIOS.baseline_broker_15y, CONFIG);
      assert(res.monthlySeries.length === 180, 'Ожидалось 180 помесячных точек');
      assert(res.yearlyRows.length === 15, 'Ожидалось 15 годовых строк');

      checkNominalBalanceIdentity(res, 'Тест 1', 1e-6);

      const lastRow = res.yearlyRows[14];
      const prevRow = res.yearlyRows[13];
      assertClose(lastRow.liquidationNominal, res.summary.finalCapitalNominal, 1e-9, 'Финал таблицы = summary');
      assert(lastRow.liquidationNominal > prevRow.liquidationNominal, 'Отсутствие обрыва в финальном году');

      // Колонка 2 (внесено за год, включая старт в 1-м году) сходится с колонкой 3 (всего взносов)
      const sumCol2Nom = res.yearlyRows.reduce((acc, r) => acc + r.yearlyContributionNominal, 0);
      const sumCol2Real = res.yearlyRows.reduce((acc, r) => acc + r.yearlyContributionReal, 0);
      assertClose(sumCol2Nom, res.summary.ownContributionsNominal, 1e-6, 'Сумма колонки 2 (номинал)');
      assertClose(sumCol2Real, res.summary.ownContributionsReal, 1e-6, 'Сумма колонки 2 (реал)');

      const expectedFisher = (1.14 * (1 - 0.008)) / 1.07 - 1;
      assertClose(res.summary.realAnnualNetReturn, expectedFisher, 1e-12, 'Формула Фишера');
      assertClose(res.monthlyRentReal, (res.summary.finalCapitalReal * 0.04) / 12, 1e-9, 'Правило 4%');
      assert(res.warnings.filter((w) => w.showInWarningsBanner).length === 0, 'Нет лишних баннеров в базовом сценарии');

      return `Итог реал: ${Math.round(res.summary.finalCapitalReal).toLocaleString('ru-RU')} ₽ | ном.: ${Math.round(res.summary.finalCapitalNominal).toLocaleString('ru-RU')} ₽`;
    }
  },
  {
    id: 2,
    name: 'Нулевые искажения (0% инфляция, 0% комиссии) + проверка (t - 1) при r = infl',
    run() {
      const res = FinanceCore.buildComparison(SCENARIOS.zero_distortions_10y, CONFIG);
      checkNominalBalanceIdentity(res, 'Тест 2a', 1e-6);

      assertClose(res.summary.finalCapitalReal, res.summary.finalCapitalNominal, 1e-9, 'Real === Nominal (итог)');
      assertClose(res.summary.ownContributionsReal, res.summary.ownContributionsNominal, 1e-9, 'Real === Nominal (взносы)');
      assertClose(res.depositBenchmark.finalReal, res.depositBenchmark.finalNominal, 1e-9, 'Real === Nominal (вклад)');
      assertClose(res.noFeeComparison.netFeeDragNominal, 0, 1e-9, 'netFeeDrag === 0');
      assertClose(res.summary.grossFeeLossNominal, 0, 1e-9, 'grossFeeLoss === 0');

      // Сверка с закрытой формулой annuity due
      const rM = Math.pow(1.12, 1 / 12) - 1;
      const m = 120;
      const pow = Math.pow(1 + rM, m);
      const closedFormPaper = 100000 * pow + 15000 * ((pow - 1) / rM) * (1 + rM);
      assertClose(res.summary.paperBalanceNominal, closedFormPaper, 1e-4, 'Совпадение с формулой сложного процента');

      // Проверка конвенции (t - 1) при нулевой реальной доходности (r = infl = 7%, fee = 0%)
      const resZeroReal = FinanceCore.buildComparison(SCENARIOS.zero_real_return_15y, CONFIG);
      assertClose(resZeroReal.summary.realAnnualNetReturn, 0, 1e-12, 'r_real === 0');
      assertClose(
        resZeroReal.summary.paperBalanceReal,
        resZeroReal.summary.ownContributionsReal,
        1e-6,
        'Конвенция (t - 1): реальный баланс === реальным взносам до налогов'
      );

      return `paper(0%/0%): ${Math.round(res.summary.paperBalanceNominal).toLocaleString('ru-RU')} ₽ | diff(r=infl): ${(resZeroReal.summary.paperBalanceReal - resZeroReal.summary.ownContributionsReal).toFixed(6)} ₽`;
    }
  },
  {
    id: 3,
    name: 'Отрицательная реальная доходность и номинальный убыток (tax === 0)',
    run() {
      const negReal = FinanceCore.buildComparison({
        startCapital: 100000,
        monthlyContribution: 15000,
        indexContributions: true,
        years: 10,
        nominalReturn: 0.03,
        inflationRate: 0.10,
        annualFee: 0.008,
        taxMode: 'broker'
      }, CONFIG);

      assert(negReal.summary.realAnnualNetReturn < 0, 'realAnnualNetReturn < 0');
      assert(negReal.summary.finalCapitalReal < negReal.summary.ownContributionsReal, 'Реальный капитал ниже реальных взносов');
      const negFlag = negReal.warnings.find((w) => w.code === 'NEGATIVE_REAL_RETURN');
      assert(negFlag && negFlag.showInWarningsBanner === false, 'NEGATIVE_REAL_RETURN — только флаг состояния');

      const lossRes = FinanceCore.buildComparison({
        startCapital: 100000,
        monthlyContribution: 15000,
        indexContributions: false,
        years: 10,
        nominalReturn: 0.02,
        inflationRate: 0.07,
        annualFee: 0.05,
        taxMode: 'broker'
      }, CONFIG);

      checkNominalBalanceIdentity(lossRes, 'Тест 3b (убыток)', 1e-6);
      assert(lossRes.summary.paperBalanceNominal < lossRes.summary.ownContributionsNominal, 'Номинальный убыток');
      assert(lossRes.summary.taxPaidNominal === 0, 'Отрицательный налог запрещён (tax === 0)');
      assertClose(lossRes.summary.finalCapitalNominal, lossRes.summary.paperBalanceNominal, 1e-9, 'Без налога ликвидация = бумажному');

      return `r_real(3%/10%): ${(negReal.summary.realAnnualNetReturn * 100).toFixed(2)}% | tax(убыток): ${lossRes.summary.taxPaidNominal} ₽`;
    }
  },
  {
    id: 4,
    name: 'ЛДВ: 2 года (откат на НДФЛ) vs 5 лет (FIFO-партии >= 36 мес.)',
    run() {
      const ldv2 = FinanceCore.buildComparison(SCENARIOS.ldv_2y_early, CONFIG);
      const broker2 = FinanceCore.buildComparison({ ...SCENARIOS.ldv_2y_early, taxMode: 'broker' }, CONFIG);

      checkNominalBalanceIdentity(ldv2, 'Тест 4 (ЛДВ 2 г.)', 1e-6);
      assertClose(ldv2.summary.taxPaidNominal, broker2.summary.taxPaidNominal, 1e-9, 'На 2 годах ЛДВ === обычному НДФЛ');
      assert(ldv2.summary.isTaxBenefitActive === false, 'Льгота на 2 годах неактивна');
      const warn2 = ldv2.warnings.find((w) => w.code === 'LDV_EARLY_CLOSE');
      assert(warn2 && warn2.severity === 'ochre' && warn2.showInWarningsBanner === true, 'Есть охровое предупреждение ЛДВ');

      const ldv5 = FinanceCore.buildComparison(SCENARIOS.ldv_5y_qualified, CONFIG);
      const broker5 = FinanceCore.buildComparison({ ...SCENARIOS.ldv_5y_qualified, taxMode: 'broker' }, CONFIG);

      checkNominalBalanceIdentity(ldv5, 'Тест 4 (ЛДВ 5 л.)', 1e-6);
      assert(ldv5.summary.isTaxBenefitActive === true, 'Льгота на 5 годах активна');
      assert(!ldv5.warnings.some((w) => w.code === 'LDV_EARLY_CLOSE'), 'На 5 годах нет предупреждения ЛДВ');
      assert(ldv5.summary.taxPaidNominal < broker5.summary.taxPaidNominal, 'На 5 годах налог ЛДВ ниже обычного счёта');
      assert(ldv5.summary.taxPaidNominal > 0, 'Свежие партии (< 36 мес.) облагаются НДФЛ');

      // Разовый взнос без пополнений на 5 лет должен полностью освободиться в пределах 15 млн ₽
      const lump5 = FinanceCore.buildComparison({
        startCapital: 1000000,
        monthlyContribution: 0,
        indexContributions: false,
        years: 5,
        nominalReturn: 0.14,
        inflationRate: 0.07,
        annualFee: 0.008,
        taxMode: 'ldv'
      }, CONFIG);
      assertClose(lump5.summary.taxPaidNominal, 0, 1e-6, 'Разовый взнос на 5 лет полностью освобождён от НДФЛ');

      return `Налог ЛДВ 5л: ${Math.round(ldv5.summary.taxPaidNominal).toLocaleString('ru-RU')} ₽ vs брокер: ${Math.round(broker5.summary.taxPaidNominal).toLocaleString('ru-RU')} ₽`;
    }
  },
  {
    id: 5,
    name: 'ИИС-3: 2 года (возврат вычетов) vs 5 лет (лаг 3 мес., без рекурсии)',
    run() {
      const iis2 = FinanceCore.buildComparison(SCENARIOS.iis3_2y_early, CONFIG);
      checkNominalBalanceIdentity(iis2, 'Тест 5 (ИИС-3 2 г.)', 1e-6);
      assert(iis2.summary.taxDeductionsNominal === 0, 'На 2 годах вычеты обнуляются');
      assert(iis2.summary.pendingDeductionsNominal === 0, 'На 2 годах нет ожидаемого вычета');
      assert(iis2.yearlyRows[1].returnedDeductionsNominal > 0, 'Вычет 1-го года возвращается государству');
      assert(iis2.summary.taxPaidNominal > 0, 'На 2 годах удерживается НДФЛ на прибыль');
      assert(iis2.summary.isTaxBenefitActive === false, 'Льгота на 2 годах неактивна');
      const warn2 = iis2.warnings.find((w) => w.code === 'IIS3_EARLY_CLOSE');
      assert(warn2 && warn2.severity === 'ochre' && warn2.showInWarningsBanner === true, 'Есть охровое предупреждение ИИС-3');

      const iis5 = FinanceCore.buildComparison(SCENARIOS.iis3_5y_qualified, CONFIG);
      const broker5 = FinanceCore.buildComparison({ ...SCENARIOS.iis3_5y_qualified, taxMode: 'broker' }, CONFIG);

      checkNominalBalanceIdentity(iis5, 'Тест 5 (ИИС-3 5 л.)', 1e-6);
      assert(iis5.summary.isTaxBenefitActive === true, 'Льгота на 5 годах активна');
      assert(iis5.summary.taxPaidNominal === 0, 'Прибыль в пределах 30 млн ₽ освобождена');
      assertClose(
        iis5.summary.ownContributionsNominal,
        broker5.summary.ownContributionsNominal,
        1e-9,
        'Вычеты не смешиваются с собственными взносами'
      );

      // Проверка лага 3 месяца: вычет 1-го года поступает строго в месяце 15 (индекс 14)
      for (let idx = 0; idx < 14; idx += 1) {
        assert(iis5.monthlySeries[idx].deductionInflowNominal === 0, `Месяц ${idx + 1} не должен содержать вычета`);
      }
      const expectedY1Ded = Math.min(100000 + 12 * 15000, CONFIG.iis3.deductionBaseLimit) * CONFIG.iis3.deductionRate;
      assertClose(iis5.monthlySeries[14].deductionInflowNominal, expectedY1Ded, 1e-9, 'Вычет 1-го года в месяце 15');
      assert(iis5.summary.pendingDeductionsNominal > 0, 'Ожидаемый вычет 5-го года зафиксирован');

      // Проверка потолка базы вычета 400 000 ₽ и отсутствия рекурсии
      const iisCapDed = FinanceCore.buildComparison({
        startCapital: 0,
        monthlyContribution: 50000,
        indexContributions: false,
        years: 5,
        nominalReturn: 0.14,
        inflationRate: 0.07,
        annualFee: 0.008,
        taxMode: 'iis3',
        useIis3Deduction: true
      }, CONFIG);
      assertClose(iisCapDed.summary.taxDeductionsNominal, 5 * 52000, 1e-9, 'Потолок вычета 52 000 ₽/год (без рекурсии)');

      // Проверка выключенного чекбокса официального дохода
      const iisNoDed = FinanceCore.buildComparison({ ...SCENARIOS.iis3_5y_qualified, useIis3Deduction: false }, CONFIG);
      assert(iisNoDed.summary.taxDeductionsNominal === 0, 'Без официального дохода вычетов нет');
      assert(iisNoDed.summary.taxPaidNominal === 0, 'Прибыль на ИИС-3 всё равно освобождена от НДФЛ');

      return `Вычеты 5л: ${Math.round(iis5.summary.taxDeductionsNominal).toLocaleString('ru-RU')} ₽ (ожид.: ${Math.round(iis5.summary.pendingDeductionsNominal).toLocaleString('ru-RU')} ₽)`;
    }
  },
  {
    id: 6,
    name: 'Потолок освобождаемой прибыли ИИС-3 (~30 млн ₽)',
    run() {
      const res = FinanceCore.buildComparison(SCENARIOS.iis3_35y_over_30m_cap, CONFIG);
      const broker = FinanceCore.buildComparison({ ...SCENARIOS.iis3_35y_over_30m_cap, taxMode: 'broker' }, CONFIG);

      checkNominalBalanceIdentity(res, 'Тест 6 (потолок ИИС-3)', 1e-2);

      const finalRow = res.yearlyRows[res.yearlyRows.length - 1];
      const investProfit = res.summary.paperBalanceNominal - res.summary.ownContributionsNominal - finalRow.receivedDeductionsNominal;
      assert(investProfit > CONFIG.iis3.profitExemptionLimit, 'Прибыль должна превышать 30 млн ₽');

      const expectedTax = FinanceCore.calcNdfl(investProfit - CONFIG.iis3.profitExemptionLimit, CONFIG);
      assertClose(res.summary.taxPaidNominal, expectedTax, 1e-4, 'Налог строго на превышение над 30 млн ₽');
      assert(res.summary.finalCapitalNominal > broker.summary.finalCapitalNominal, 'ИИС-3 с вычетами выгоднее по итогу на руки');

      // Сравнение налога при идентичных взносах (без реинвестированных вычетов)
      const iisNoDed = FinanceCore.buildComparison({ ...SCENARIOS.iis3_35y_over_30m_cap, useIis3Deduction: false }, CONFIG);
      assert(
        iisNoDed.summary.taxPaidNominal > 0 && iisNoDed.summary.taxPaidNominal < broker.summary.taxPaidNominal,
        'При равных взносах налог ИИС-3 ниже обычного счёта, но превышение обложено'
      );
      assertClose(
        broker.summary.taxPaidNominal - iisNoDed.summary.taxPaidNominal,
        CONFIG.iis3.profitExemptionLimit * CONFIG.ndfl.highRate,
        1e-2,
        'Экономия ровно 15% от 30 млн ₽'
      );
      return `Прибыль: ${(investProfit / 1e6).toFixed(1)} млн ₽ | Налог ИИС-3: ${(res.summary.taxPaidNominal / 1e6).toFixed(2)} млн ₽`;
    }
  },
  {
    id: 7,
    name: 'Перекрёстный эффект Fee Drag и налоговый щит',
    run() {
      const res = FinanceCore.buildComparison({
        ...SCENARIOS.baseline_broker_15y,
        annualFee: 0.015
      }, CONFIG);

      checkNominalBalanceIdentity(res, 'Тест 7 (обычный счёт)', 1e-6);
      assert(res.noFeeComparison.netFeeDragNominal > 0, 'netFeeDrag > 0');
      assert(res.noFeeComparison.taxShieldNominal > 0, 'Налоговый щит > 0 на прибыльном обычном счёте');
      assert(res.noFeeComparison.netFeeDragNominal < res.summary.grossFeeLossNominal, 'netFeeDrag < grossFeeLoss');
      assertClose(
        res.noFeeComparison.netFeeDragNominal + res.noFeeComparison.taxShieldNominal,
        res.summary.grossFeeLossNominal,
        1e-6,
        'netFeeDrag + taxShield === grossFeeLoss'
      );

      // На ИИС-3 (5 лет, прибыль < 30 млн, налог 0) щит = 0 и netFeeDrag === grossFeeLoss
      const iis5 = FinanceCore.buildComparison(SCENARIOS.iis3_5y_qualified, CONFIG);
      checkNominalBalanceIdentity(iis5, 'Тест 7 (ИИС-3 5л)', 1e-6);
      assertClose(iis5.noFeeComparison.taxShieldNominal, 0, 1e-9, 'На безналоговом ИИС-3 налоговый щит = 0');
      assertClose(iis5.noFeeComparison.netFeeDragNominal, iis5.summary.grossFeeLossNominal, 1e-6, 'netFeeDrag === grossFeeLoss при нулевом налоге');

      return `Gross: ${Math.round(res.summary.grossFeeLossNominal).toLocaleString('ru-RU')} ₽ | Net: ${Math.round(res.noFeeComparison.netFeeDragNominal).toLocaleString('ru-RU')} ₽ | Щит: ${Math.round(res.noFeeComparison.taxShieldNominal).toLocaleString('ru-RU')} ₽`;
    }
  },
  {
    id: 8,
    name: 'Граничные кейсы: нули (0 ₽ / 0 ₽), триллионы (40 л., 35%, 500k) и налог вклада',
    run() {
      // 8a. Нули
      const zeros = FinanceCore.buildComparison({
        startCapital: 0,
        monthlyContribution: 0,
        indexContributions: true,
        years: 15,
        nominalReturn: 0.14,
        inflationRate: 0.07,
        annualFee: 0.008,
        taxMode: 'broker'
      }, CONFIG);

      assert(Number.isFinite(zeros.summary.finalCapitalNominal) && zeros.summary.finalCapitalNominal === 0, 'Номинал = 0 без NaN');
      assert(Number.isFinite(zeros.summary.finalCapitalReal) && zeros.summary.finalCapitalReal === 0, 'Реал = 0 без NaN');
      assert(zeros.depositBenchmark.finalNominal === 0 && zeros.monthlyRentReal === 0, 'Вклад и рента = 0');
      const zeroFlag = zeros.warnings.find((w) => w.code === 'ZERO_CAPITAL');
      assert(zeroFlag && zeroFlag.showInWarningsBanner === false, 'ZERO_CAPITAL — только флаг для main-chart-empty');

      // 8b. Триллионы и предупреждение о высокой доходности
      const trillions = FinanceCore.buildComparison({
        startCapital: 10000000,
        monthlyContribution: 500000,
        indexContributions: true,
        years: 40,
        nominalReturn: 0.35,
        inflationRate: 0.07,
        annualFee: 0.008,
        taxMode: 'broker'
      }, CONFIG);

      assert(Number.isFinite(trillions.summary.finalCapitalNominal), 'Конечное число без Infinity/NaN');
      assert(trillions.summary.finalCapitalNominal > 1e12, 'Итог превышает 1 трлн ₽');
      checkNominalBalanceIdentity(trillions, 'Тест 8b (триллионы)', 1.0);
      const highYieldWarn = trillions.warnings.find((w) => w.code === 'HIGH_YIELD');
      assert(highYieldWarn && highYieldWarn.severity === 'ochre' && highYieldWarn.showInWarningsBanner === true, 'Предупреждение HIGH_YIELD');

      // 8c. Налог на банковский вклад (срабатывает при превышении 180 000 ₽/год и = 0 ниже лимита)
      const smallDep = FinanceCore.simulateDepositBenchmark({
        startCapital: 100000,
        monthlyContribution: 0,
        indexContributions: false,
        years: 1,
        inflationRate: 0.07
      }, CONFIG);
      assert(smallDep.totalTaxNominal === 0, 'Малый вклад не облагается налогом');

      const bigDep = FinanceCore.simulateDepositBenchmark({
        startCapital: 5000000,
        monthlyContribution: 0,
        indexContributions: false,
        years: 5,
        inflationRate: 0.07
      }, CONFIG);
      assert(bigDep.totalTaxNominal > 0, 'Крупный вклад удерживает ежегодный налог сверх лимита');

      return `Триллионы: ${(trillions.summary.finalCapitalNominal / 1e12).toFixed(2)} трлн ₽ | Налог крупного вклада (5л): ${Math.round(bigDep.totalTaxNominal).toLocaleString('ru-RU')} ₽`;
    }
  }
];

let passed = 0;
for (const t of tests) {
  try {
    const info = t.run();
    passed += 1;
    console.log(`[PASS] #${t.id}: ${t.name} -> ${info}`);
  } catch (err) {
    console.error(`[FAIL] #${t.id}: ${t.name}`);
    console.error(`       ${err.message}`);
  }
}

console.log(`\nИтого автотестов FinanceCore: ${passed}/${tests.length}`);
if (passed !== tests.length) {
  process.exit(1);
}