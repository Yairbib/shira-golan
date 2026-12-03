-- English version: title_en / place_en on projects. Non-destructive (adds columns, fills only empty ones).
alter table public.projects add column if not exists title_en text not null default '';
alter table public.projects add column if not exists place_en text not null default '';

-- English for the projects that exist today (only where still empty; Shira can edit in the admin)
update public.projects p set title_en = v.te, place_en = v.pe
from (values
  ('פנטהאוז עם תקרה משופעת', 'Penthouse with a sloped ceiling', 'Full planning and design, 2026'),
  ('דירת יוקרה בשערי חסד', 'Luxury apartment in Shaarei Hesed', 'Rehavia, Jerusalem, 2025'),
  ('יחידת אורחים', 'Guest suite', 'A monochrome look, 2025'),
  ('בית פרטי ברמת בית שמש', 'Private house in Ramat Beit Shemesh', 'M3 neighborhood, full planning and design'),
  ('שדרוג דירת קבלן', 'New-build apartment upgrade', 'Givat Ze''ev'),
  ('דירת נופש', 'Holiday apartment', 'Jerusalem'),
  ('פנטהאוז מעוצב', 'Designed penthouse', 'Beit Shemesh'),
  ('תכנון מטבח', 'Kitchen design', 'Jerusalem'),
  ('דירה בבניין בוטיק', 'Apartment in a boutique building', 'Rehavia, rendering at planning stage')
) as v(t, te, pe)
where p.title = v.t and p.title_en = '';
