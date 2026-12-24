-- 3D models are now stored in several formats, one after another in one file. The summary says which.
-- Those from before have only the first. The others appear when the model is built again.

UPDATE solids SET summary = json_set(
  summary,
  '$.schema_version', '1.1.0',
  '$.files', json_array(json_object('format', 'glb', 'size', size_bytes))
);
