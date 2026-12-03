---
description: Use when asked to fill one custom field on a list of companies, contacts or deals (the fill-field workflow's batches from a field's Fill the rest button, or a member asking to fill a field on some records).
---

# Fill a field on a batch of records

Fill one agent-filled custom field on each record you were given, without asking the member.
Each record gets a value only where a source answers the field's brief. Members see each value
as soon as you save it: save each one when you have it, never collect them for one final batch.

Load the `comp-tools` skill first if you haven't in this chat: it has each tool's exact
parameter names.

1. Read the field's brief: `connections__comp__list_fields` with the field's entity (`company`,
   `contact` or `deal`). Find the field by its id. The brief says what counts as an answer; a
   select field also lists the option labels you may use. If the field is gone, is not agent
   filled or has no brief, fill nothing.
2. For each record, read what Comp AI already knows before any web search:
   - its fields and current values: `connections__comp__list_fields` with the entity and the
     record's id (`record_id`);
   - the record itself and its research brief: `connections__comp__get_company`,
     `connections__comp__get_contact` or `connections__comp__get_deal`;
   - its memory: `connections__comp__search_memory` with the record's `companyId`, `contactId` or
     `dealId` and the field's label as the query.

   An answer from what Comp AI already knows needs no web search. Search the web
   (`web_search`, `connections__comp__read_web_page`, `connections__comp__lookup_company`) only
   for the records Comp AI cannot answer.
3. Set a value with `connections__comp__set_field_value` only where a source answers the brief:
   the field's id or key, the record's id and the value in the field's type (an option label for
   a select, YYYY-MM-DD for a date, true or false for a checkbox). When no source answers it,
   leave the record empty and count it as unanswered. Never guess.
4. Never change a value a member set. Skip a record whose value a member set (`setBy` is
   `member`). Replace a value an agent set only when the task says to replace agent values.
   Never pass `replace_member_value`.

When a workflow step runs this skill, end with the result the step asks for: `filled` is how
many records got a value, `unanswered` is how many had no sourced answer, and `not_found` lists
the IDs of those records with no sourced answer (an empty list when every record got a value).
Count a record a member set, or one you skipped, in neither. Otherwise, reply in one or two
sentences: how many records you filled, and which ones had no answer.
