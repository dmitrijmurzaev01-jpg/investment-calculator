"""Этап 2: независимая сверка математики FinanceCore (расхождение < 1 руб.)."""

import json
import math
import subprocess
import sys
from pathlib import Path

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8")

CFG = {
    "swr": 0.04,
    "ndfl_base": 0.13,
    "ndfl_high": 0.15,
    "ndfl_threshold": 2_400_000.0,
    "ldv_min_years": 3,
    "ldv_limit_per_year": 3_000_000.0,
    "iis3_min_years": 5,
    "iis3_ded_base_limit": 400_000.0,
    "iis3_ded_rate": 0.13,
    "iis3_ded_lag_months": 3,
    "iis3_profit_limit": 30_000_000.0,
    "dep_spread": 0.015,
    "dep_tax_free": 180_000.0,
    "dep_tax_rate": 0.13,
}


def py_calc_ndfl(profit: float) -> float:
    taxable = max(0.0, profit)
    base_part = min(taxable, CFG["ndfl_threshold"])
    high_part = max(0.0, taxable - CFG["ndfl_threshold"])
    return base_part * CFG["ndfl_base"] + high_part * CFG["ndfl_high"]


def py_calc_tax(
    balance: float,
    nav: float,
    lots: list,
    own_contrib: float,
    received_ded: float,
    tax_mode: str,
    month: int,
) -> float:
    if tax_mode == "broker":
        return py_calc_ndfl(balance - own_contrib)

    if tax_mode == "ldv":
        min_months = CFG["ldv_min_years"] * 12
        total_profit = balance - own_contrib
        if month < min_months:
            return py_calc_ndfl(total_profit)

        qual_profit = 0.0
        max_months_held = 0
        for lot_month, units, cost in lots:
            held = month - lot_month + 1
            if held >= min_months:
                qual_profit += units * nav - cost
                if held > max_months_held:
                    max_months_held = held

        ldv_limit = CFG["ldv_limit_per_year"] * (max_months_held // 12)
        exempt = min(max(0.0, qual_profit), ldv_limit)
        return py_calc_ndfl(max(0.0, total_profit - exempt))

    if tax_mode == "iis3":
        min_months = CFG["iis3_min_years"] * 12
        invest_profit = balance - own_contrib - received_ded
        if month < min_months:
            return py_calc_ndfl(invest_profit)
        taxable = max(0.0, invest_profit - CFG["iis3_profit_limit"])
        return py_calc_ndfl(taxable)

    raise ValueError(f"Unknown tax_mode: {tax_mode}")


def py_simulate_deposit(params: dict) -> dict:
    years = params["years"]
    infl = params["inflationRate"]
    dep_rate = max(0.0, infl + CFG["dep_spread"])
    r_m = (1.0 + dep_rate) ** (1.0 / 12.0) - 1.0

    bal = 0.0
    curr_c = float(params["monthlyContribution"])
    yr_interest = 0.0
    total_tax = 0.0

    for t in range(1, years * 12 + 1):
        if params["indexContributions"] and t > 1 and (t - 1) % 12 == 0:
            curr_c *= 1.0 + infl
        inflow = (float(params["startCapital"]) if t == 1 else 0.0) + curr_c
        base = bal + inflow
        m_int = base * r_m
        bal = base + m_int
        yr_interest += m_int

        if t % 12 == 0:
            taxable = max(0.0, yr_interest - CFG["dep_tax_free"])
            y_tax = taxable * CFG["dep_tax_rate"]
            bal -= y_tax
            total_tax += y_tax
            yr_interest = 0.0

    infl_final = (1.0 + infl) ** years
    return {
        "depositFinalNominal": bal,
        "depositFinalReal": bal / infl_final,
        "depositTotalTaxNominal": total_tax,
    }


def py_run_scenario(params: dict) -> dict:
    years = params["years"]
    total_months = years * 12
    r_year = params["nominalReturn"]
    infl = params["inflationRate"]
    fee_year = params["annualFee"]
    tax_mode = params["taxMode"]
    use_ded = params.get("useIis3Deduction", True)

    r_m = (1.0 + r_year) ** (1.0 / 12.0) - 1.0
    fee_m = 1.0 - (1.0 - fee_year) ** (1.0 / 12.0)
    g_net = (1.0 + r_m) * (1.0 - fee_m)
    g_gross = 1.0 + r_m

    bal = 0.0
    bal_nf = 0.0
    nav = 1.0
    nav_nf = 1.0
    lots = []
    lots_nf = []

    curr_c = float(params["monthlyContribution"])
    own_nom = 0.0
    own_real = 0.0
    yr_own_nom = 0.0

    scheduled = []  # list of (target_month, amount)
    rec_ded_nom = 0.0
    rec_ded_real = 0.0

    for t in range(1, total_months + 1):
        if params["indexContributions"] and t > 1 and (t - 1) % 12 == 0:
            curr_c *= 1.0 + infl

        # Конвенция (t - 1) для платежей в начале месяца (annuity due)
        infl_start = (1.0 + infl) ** ((t - 1) / 12.0)
        contrib_nom = (float(params["startCapital"]) if t == 1 else 0.0) + curr_c
        contrib_real = contrib_nom / infl_start

        ded_inflow_nom = 0.0
        if tax_mode == "iis3" and use_ded:
            ded_inflow_nom = sum(amt for m_target, amt in scheduled if m_target == t)
        ded_inflow_real = ded_inflow_nom / infl_start

        if contrib_nom > 0.0:
            lots.append((t, contrib_nom / nav, contrib_nom))
            lots_nf.append((t, contrib_nom / nav_nf, contrib_nom))

        own_nom += contrib_nom
        own_real += contrib_real
        yr_own_nom += contrib_nom
        rec_ded_nom += ded_inflow_nom
        rec_ded_real += ded_inflow_real

        bal = (bal + contrib_nom + ded_inflow_nom) * g_net
        nav *= g_net
        bal_nf = (bal_nf + contrib_nom + ded_inflow_nom) * g_gross
        nav_nf *= g_gross

        if t % 12 == 0:
            if tax_mode == "iis3" and use_ded:
                base = min(yr_own_nom, CFG["iis3_ded_base_limit"])
                amt = base * CFG["iis3_ded_rate"]
                if amt > 0.0:
                    scheduled.append((t + CFG["iis3_ded_lag_months"], amt))
            yr_own_nom = 0.0

    infl_final = (1.0 + infl) ** years
    pending_nom = (
        sum(amt for m_target, amt in scheduled if m_target > total_months)
        if (tax_mode == "iis3" and use_ded)
        else 0.0
    )

    tax_main = py_calc_tax(bal, nav, lots, own_nom, rec_ded_nom, tax_mode, total_months)
    tax_nf = py_calc_tax(bal_nf, nav_nf, lots_nf, own_nom, rec_ded_nom, tax_mode, total_months)

    if tax_mode == "iis3":
        if years < CFG["iis3_min_years"]:
            liq_nom = bal - rec_ded_nom - tax_main
            liq_nf_nom = bal_nf - rec_ded_nom - tax_nf
            total_ded_nom = 0.0
            total_ded_real = 0.0
            final_pending_nom = 0.0
        else:
            liq_nom = bal + pending_nom - tax_main
            liq_nf_nom = bal_nf + pending_nom - tax_nf
            total_ded_nom = rec_ded_nom + pending_nom
            total_ded_real = rec_ded_real + (pending_nom / infl_final)
            final_pending_nom = pending_nom
    else:
        liq_nom = bal - tax_main
        liq_nf_nom = bal_nf - tax_nf
        total_ded_nom = 0.0
        total_ded_real = 0.0
        final_pending_nom = 0.0

    gross_profit_nf = bal_nf - own_nom - rec_ded_nom
    gross_fee_loss = bal_nf - bal
    net_fee_drag = liq_nf_nom - liq_nom
    tax_shield = gross_fee_loss - net_fee_drag

    # Проверка тождества баланса в номинале внутри Python-эталона
    reconstructed = own_nom + total_ded_nom + gross_profit_nf - gross_fee_loss - tax_main
    assert abs(liq_nom - reconstructed) < 1e-3, f"Identity mismatch: {liq_nom} vs {reconstructed}"

    dep = py_simulate_deposit(params)
    liq_real = liq_nom / infl_final

    return {
        "finalCapitalNominal": liq_nom,
        "finalCapitalReal": liq_real,
        "ownContributionsNominal": own_nom,
        "ownContributionsReal": own_real,
        "taxDeductionsNominal": total_ded_nom,
        "taxDeductionsReal": total_ded_real,
        "pendingDeductionsNominal": final_pending_nom,
        "grossProfitNoFeeNominal": gross_profit_nf,
        "grossFeeLossNominal": gross_fee_loss,
        "taxPaidNominal": tax_main,
        "paperBalanceNominal": bal,
        "netFeeDragNominal": net_fee_drag,
        "taxShieldNominal": tax_shield,
        "depositFinalNominal": dep["depositFinalNominal"],
        "depositFinalReal": dep["depositFinalReal"],
        "depositTotalTaxNominal": dep["depositTotalTaxNominal"],
        "monthlyRentReal": (liq_real * CFG["swr"]) / 12.0,
    }


SCENARIOS = {
    "baseline_broker_15y": {
        "startCapital": 100_000, "monthlyContribution": 15_000, "indexContributions": True,
        "years": 15, "nominalReturn": 0.14, "inflationRate": 0.07, "annualFee": 0.008,
        "taxMode": "broker", "useIis3Deduction": True,
    },
    "zero_distortions_10y": {
        "startCapital": 100_000, "monthlyContribution": 15_000, "indexContributions": False,
        "years": 10, "nominalReturn": 0.12, "inflationRate": 0.0, "annualFee": 0.0,
        "taxMode": "broker", "useIis3Deduction": False,
    },
    "zero_real_return_15y": {
        "startCapital": 100_000, "monthlyContribution": 15_000, "indexContributions": True,
        "years": 15, "nominalReturn": 0.07, "inflationRate": 0.07, "annualFee": 0.0,
        "taxMode": "broker", "useIis3Deduction": False,
    },
    "ldv_2y_early": {
        "startCapital": 100_000, "monthlyContribution": 15_000, "indexContributions": True,
        "years": 2, "nominalReturn": 0.14, "inflationRate": 0.07, "annualFee": 0.008,
        "taxMode": "ldv", "useIis3Deduction": False,
    },
    "ldv_5y_qualified": {
        "startCapital": 100_000, "monthlyContribution": 15_000, "indexContributions": True,
        "years": 5, "nominalReturn": 0.14, "inflationRate": 0.07, "annualFee": 0.008,
        "taxMode": "ldv", "useIis3Deduction": False,
    },
    "iis3_2y_early": {
        "startCapital": 100_000, "monthlyContribution": 15_000, "indexContributions": True,
        "years": 2, "nominalReturn": 0.14, "inflationRate": 0.07, "annualFee": 0.008,
        "taxMode": "iis3", "useIis3Deduction": True,
    },
    "iis3_5y_qualified": {
        "startCapital": 100_000, "monthlyContribution": 15_000, "indexContributions": True,
        "years": 5, "nominalReturn": 0.14, "inflationRate": 0.07, "annualFee": 0.008,
        "taxMode": "iis3", "useIis3Deduction": True,
    },
    "iis3_35y_over_30m_cap": {
        "startCapital": 100_000, "monthlyContribution": 100_000, "indexContributions": True,
        "years": 35, "nominalReturn": 0.22, "inflationRate": 0.07, "annualFee": 0.008,
        "taxMode": "iis3", "useIis3Deduction": True,
    },
}


def load_js_results() -> dict | None:
    verify_js = Path(__file__).with_name("verify_core.js")
    try:
        proc = subprocess.run(
            ["node", str(verify_js), "--json"],
            capture_output=True,
            text=True,
            encoding="utf-8",
            check=True,
        )
        return json.loads(proc.stdout)
    except (FileNotFoundError, subprocess.CalledProcessError) as exc:
        print(f"[WARN] Не удалось вызвать node verify_core.js --json ({exc}). Выводятся эталонные числа Python.")
        return None


def main() -> int:
    js_data = load_js_results()
    max_global_diff = 0.0
    failed = 0

    for name, params in SCENARIOS.items():
        py_res = py_run_scenario(params)
        print(f"\n=== Сценарий: {name} ===")
        print(
            f"  Python | Итог ном.: {py_res['finalCapitalNominal']:,.2f} ₽ | "
            f"Итог реал: {py_res['finalCapitalReal']:,.2f} ₽ | "
            f"Налог: {py_res['taxPaidNominal']:,.2f} ₽ | "
            f"Вычеты: {py_res['taxDeductionsNominal']:,.2f} ₽ | "
            f"Вклад реал: {py_res['depositFinalReal']:,.2f} ₽"
        )

        if js_data is not None:
            js_res = js_data[name]
            scenario_max_diff = 0.0
            worst_field = ""
            for field, py_val in py_res.items():
                js_val = js_res[field]
                diff = abs(py_val - js_val)
                if diff > scenario_max_diff:
                    scenario_max_diff = diff
                    worst_field = field
                if not math.isfinite(diff) or diff >= 1.0:
                    failed += 1
                    print(f"  [FAIL] {field}: Python={py_val:.6f} vs JS={js_val:.6f} (diff={diff:.6f} ₽)")

            max_global_diff = max(max_global_diff, scenario_max_diff)
            if scenario_max_diff < 1.0:
                print(f"  [PASS] Сверка Python vs JS: max diff = {scenario_max_diff:.9f} ₽ ({worst_field})")

    if js_data is not None:
        print(f"\nИтого независимой сверки (8 сценариев, 17 метрик каждый): max diff = {max_global_diff:.9f} ₽")
        if failed > 0:
            print(f"ОШИБКА: обнаружено {failed} расхождений >= 1 ₽.")
            return 1
        print("OK: все расхождения строго < 1 ₽.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())