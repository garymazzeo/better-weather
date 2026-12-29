# Better Weather

Shows the National Weather Service forecast for one US location at a time.

## Language

**Location**:
The spot a forecast is for, however it was chosen: by ZIP code, by city and state, or from the visitor's current position.
_Avoid_: Place

**Load**:
Getting everything for a newly chosen location, or for the saved one when the page opens.
_Avoid_: Using "load" for a refresh

**Refresh**:
Updating the current location while its forecast stays on screen.
_Avoid_: Background load, reload

**Section**:
A part of the page that gets its own data and can load or fail without the others: At a glance, the hourly charts and the forecast discussion.
_Avoid_: Using "section" alone for a part of the discussion's text; say "discussion heading"
