UPDATE db_files SET name = regexp_replace(name, '^.*/', '') WHERE mime <> 'application/vnd.google-apps.folder' AND name ~ './.';
