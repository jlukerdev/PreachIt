
## Need to fix


- Use single path for Sermons folder and set the Db location from there

- All dates are converting to previous day due to timezone

- on the sermon-card, View details button should be
    - at the top, right-aligned
    - formatted with lighter colors

- the db has the other meta data to load....

- after editing a sermon, the card needs to be updated


## Todo

- Features

    - Sermon Info view
        - For a sermon in a series
            - Show grid of other sermons in the series (just the name and part #)
                - the grid can use a horz flex layout that wraps
            - Each item should be a link to open that sermon in the view (replace current loaded sermon)
            - This area should collapse/expand

    - Sermon Browsing
        - Add sorting by date, grouping by month/year
            - grouping would alter the lazy-load logic. would need to load a month at a time or something...
        - dynamic filtering by text

    - Search
        - Need better searching
        - For Category and Theme - use auto-complete text entry?
        - AI-powered search?
        - Combine Book and Scripture into one search
    
    - Categories / Themes View
        - Better formatting
        - Quick-filter with text input

    - Scriptures View
        - Collapse by Book, add Level for each Chapter (collapse)

AI Processing

- Batches ?
