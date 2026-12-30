# Better Weather

Shows the National Weather Service forecast for one US location at a time.

## Language

**Location**:
The spot a forecast is for, however it was chosen: by ZIP code, by city and state, or from the visitor's current position.
_Avoid_: Place

**Load**:
Getting the forecast and everything else on the page for a location. Every load is either a first load or a refresh.

**First load**:
A load for a newly chosen location, or for the saved one when the page opens. Nothing for that location is on screen yet.

**Refresh**:
A load for the current location while its forecast stays on screen.
_Avoid_: Background load, reload

**Section**:
A part of the page that gets its own data and can load or fail without the others: At a glance, Radar, the hourly charts and the forecast discussion.
_Avoid_: Using "section" alone for a part of the discussion's text; say "discussion heading"

**Period**:
A day or night in the weather service's forecast, shown as one card in At a glance.

**Record**:
The highest high or lowest low measured on that date at the station.

**Average**:
The usual high or low for that date at the station, based on 1991–2020.
_Avoid_: Normal, which can sound like a judgment about the weather

**Station**:
The weather station, or official climate site, that a location's records and averages come from.
