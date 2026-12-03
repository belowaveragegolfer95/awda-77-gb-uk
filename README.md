# Dan's Clubhouse v1.5

## What's new
- **Key dates and countdowns.**
  - Add anniversaries, birthdays, holidays, golf trips and events.
  - Yearly dates show which one it is (e.g. "1st anniversary", "64th birthday"). Multi-day trips show "Day 2 of 5" while you're away.
  - On the day, the date appears in the header with a flag celebration.
  - Add one date, or all of them, to your calendar with reminders 7 days before and at 09:00 on the day.
  - Manage them in Life → Key dates. The Today "Countdowns" card shows the next three plus the next bank holiday.
- **UK bank holidays.**
  - Pulled live from GOV.UK. Choose England & Wales, Scotland or Northern Ireland, and add the next 12 months to your calendar.
  - On bank holidays the app treats the day like a weekend:
    - No commute alerts.
    - Smart order puts Weather then Golf first.
    - The commute forecast skips to the next working day.
    - The best tee-time finder includes the day.
- **Daylight & air (Today card).**
  - Sunrise and sunset with a sun-position arc, day length and whether days are getting longer or shorter.
  - Latest tee times for 18 and 9 holes today, and when after-work 9 holes become possible again.
  - Countdown to the shortest and longest day.
  - European air quality index with PM2.5, PM10, NO₂ and ozone, plus grass, tree and weed pollen levels (in season) and UV.
  - Simple advice notes, e.g. high pollen or high UV.
- **To-dos and notes.**
  - Quick-add on Today.
  - The full list in Life has due dates, overdue warnings, edit and delete.
  - "→ Renewal" and "→ Key date" turn a to-do into a renewal or key date.
  - Completed items are kept with a "Clear completed" option.
  - A scratchpad that saves as you type.
- New cards can be reordered or hidden in **Customise Today**.

## Updating
Upload `index.html` and `sw.js` to your GitHub repository to replace the old ones, then commit.
Reopen from the home-screen icon and check that the footer says **v1.5**.

## Notes
- **Data sources:** GOV.UK bank holidays, Open-Meteo forecast, and Open-Meteo/Copernicus CAMS air quality and pollen. If GOV.UK can't be reached, a built-in England & Wales list for 2026–2028 is used.
- **Pollen levels:** the bands are approximate. Pollen data is only available in season (roughly February to September).
- **After-work golf:** assumes teeing off around 18:30 and about 2h15 for 9 holes.
- All existing data carries over. The app icon was generated with Microsoft Copilot.
