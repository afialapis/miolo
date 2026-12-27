CREATE TABLE account (
    --sqlite
    --id INTEGER PRIMARY KEY AUTOINCREMENT, 
    id serial,
    username text,
    password text,
    name text,
    email text,
    active integer,
    
    google_id text,
    google_picture text,

    last_login_date integer,
    last_login_ip text,
    login_count integer DEFAULT 0,

    last_conn_at integer,
    created_at integer,
    last_update_at integer
);


INSERT INTO account 
  (username, password, name, email) 
VALUES 
  ('miolo-sample@miolo-sample.com',
   'scrypt$32768$8$1$70bb83829ccda18e6c058948aa30dc7e$f8dd28e16be698011a244ccd2e33aff8031aed3079dc25334ed7b1314e4ba97c7ea76e2d2107e09dcd21a0ecc2992bdd7854abab7fc48c8faa539efd3b5591a8', 
   'miolo-sample', 
   'miolo-sample@miolo-sample.com')
;
