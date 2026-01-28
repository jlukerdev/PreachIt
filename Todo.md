
## Need to fix

- Search
        - Click on Scripture, Theme, etc - if the text has SP chars, it causes exception



## Todo

- See Claude project and prompt for extracting additional data from the document
- Update the prompt in .py file (store it somewhere else).
        - Maybe even consider being able to set the prompt in the Config and save it to its own file. Have a "reset" that sets back to default
        - would need to be able to default the prompt before saved
- Add new properties to the Db. Store the metadata as a single column in JSON
- Update the queries and UI to use the new data
        - Title instead of document name
        - Scripture.primary flag
                  - show this in main sermon-card info
                  - other scriptures shown as "Supporting Verses"  

UI

- Menu
    - Move the horz browser menus as submenus under "Browse" menu
        - Browse menu will load "Overview"
    - Create new "Library" menu, make Index and Settings submenus
        - Index needs a new icon
    - make the sidebar pinnable

- Features

    - Show "last-indexed" date: One the Index page and at bottom of side-bar  

    - Sermon Info
          - Page that loads full details about a sermon
          - Could be either a new page to nav to, a pop-up or something that enables quick-access from the browser to the sermon and back
          - Uses the "sermon_scriptures" table to show detailed info about the scriptures that are used
          - Have a way to open or view the file
          - Show when the sermon was indexed

    - Sermon Browsing
        - Add sorting by date, grouping by month/year
            - grouping would alter the lazy-load logic. would need to load a month at a time or something...
        - dynamic filtering by text

    - Search
        - Need better searching
        - For Category and Theme - use auto-complete text entry?
        - AI-powered search?
        - Click on Scripture, Theme, etc - if the text has SP chars, it causes exception
        - Combine Book and Scripture into one search
    
    - Categories / Themes View
        - Better formatting
        - Quick-filter with text input

    - Scriptures View
        - Collapse by Book, add Level for each Chapter (collapse)

AI Processing

- Use AI to get preached metadata
- Batches ?
