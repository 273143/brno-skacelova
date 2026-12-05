# Brno MHD · Skácelova ↔ Náměstí 28. října

Samostatná živá webová aplikace (PWA pro iPhone i Android) pro trasu **Skácelova ↔ Náměstí 28. října**, včetně **nočních rozjezdů (`N93`, `N99`)**.

## Co umí
- **Živá GPS poloha přímo v prohlížeči** přes KORDIS WebSocket (`L3, L5, L9, L12, L67, N93, N99`).
- **Domů (`Skácelova → Náměstí 28. října`):**
  - Přes den/večer: přímá **`L67 (Z6)`** vs. **`L12 (Z2) → Konečného nám. (0 m na L3)`** / **Česká (`L3/L5/L9`)**.
  - Kolem půlnoci: **`N99 (Z2)`** i **`N93 (Z4)`** na Českou + pěšky vs. **zůstat v `N93` přes Hlavní nádraží přímo až na Náměstí 28. října (`0 m` chůze)**.
- **Tam (`Náměstí 28. října → Skácelova`):**
  - Přes den/odpoledne: přímá **`L67 (Z3)`** (se započteným špičkovým zdržením) vs. **`L3 / L5 / (L9 před 15:00)` (`Z2`) → `L12`**, plus pěší varianta na Českou.
  - V noci: přímý rozjezd **`N93 (Z2)`** přes Hl. nádraží vs. pěšky na Českou na **`N99`**.
- **Automatická týdenní aktualizace GTFS** přes GitHub Actions.

## Přidání na plochu iPhonu (iOS Safari)
1. Otevři stránku v **Safari** na iPhonu.
2. Klepni dole na ikonu **Sdílet (`□↑`)**.
3. Vyber **Přidat na plochu** — spustí se na celou obrazovku s vlastní ikonou.
