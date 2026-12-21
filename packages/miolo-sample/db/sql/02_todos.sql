create table todo (
  --sqlite
  --id INTEGER PRIMARY KEY AUTOINCREMENT, 
  id serial,
  description text,
  done boolean,
  --sqlite
  --created_at INTEGER DEFAULT (strftime('%s', 'now')),
  --last_update_at INTEGER DEFAULT (strftime('%s', 'now')),
  created_At int default extract(epoch from now()),
  last_update_At int default extract(epoch from now()),
  created_by int,
  last_update_by int
);

INSERT INTO todo (description, done, created_by) VALUES ('Buy milk', false, 1);
INSERT INTO todo (description, done, created_by) VALUES ('Buy eggs', true, 1);
INSERT INTO todo (description, done, created_by) VALUES ('Buy bread', false, 1);
INSERT INTO todo (description, done, created_by) VALUES ('Buy butter', true, 1);
INSERT INTO todo (description, done, created_by) VALUES ('Buy cheese', false, 1);
