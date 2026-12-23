# Resolve Holidays for Explicit Scopes

Skip network holiday lookup only for the implicit-today default. For every
explicit date, date range, or `all` scope:

1. Resolve the holiday jurisdiction separately from timezone. Use the user's
   stated jurisdiction; otherwise use the computer locale only when
   unambiguous, and ask before writing if it is ambiguous.
2. Determine every year covered by the selected commits' author and committer
   dates in the resolved timezone. For `all`, inspect the matching commits first.
3. For each required year, check the system temporary directory for
   `<country>_holiday_schedule_<YYYY>.md`, using a lowercase country slug; for
   example, `china_holiday_schedule_2026.md`.
4. If that year's file exists and contains calendar data, read it directly.
   Do not expire it by fetch month or file age.
5. If the file is absent or empty, its calendar data is unusable, or the user
   asks to search again, query official sources. A refresh bypasses cached data
   and replaces the cache only after successful validation.
6. Run dry-run with the verified `calendar_years`. Scheduling checks every date
   it visits, including dates reached by forward adjustment. If a year is
   missing, load that year's schedule, extend the rules, and repeat dry-run.
   Stop if the required official schedule is unavailable; do not apply an
   incomplete calendar.

Only when the holiday jurisdiction is mainland China (`china`), search the
State Council results by incrementing `pageNo`:

```text
https://sousuo.www.gov.cn/sousuo/search.shtml?code=17da70961a7&searchWord=%E8%8A%82%E5%81%87%E6%97%A5%E5%AE%89%E6%8E%92%E7%9A%84%E9%80%9A%E7%9F%A5&dataTypeId=107&pageNo=<N>
```

This endpoint is not a global holiday source. Do not use it for Hong Kong,
Macau, Taiwan, or any other jurisdiction. Locate that jurisdiction's official
government source and keep its cache under its own country or region slug.

Open the official notice for each required year. Extract inclusive holiday
ranges and explicit makeup workdays from the notice itself, not from a search
snippet. Cache each year separately with the fetch time, jurisdiction,
normalized dates, and source URLs. Stop instead of guessing when a schedule is
unavailable.
