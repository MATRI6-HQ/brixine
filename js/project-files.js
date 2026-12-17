// Keep each operation scoped to the project that started it, even if the drawer changes.
async function removeProjectFiles(bucket, owner, project) {
  const root = `${owner}/${project}`;
  const paths = [];
  // Include thumbnails, generated page images and uploads with missing metadata.
  await collect(root);
  async function collect(folder) {
    for (let offset = 0; ; offset += 100) {
      const { data, error } = await bucket.list(folder, { limit: 100, offset });
      if (error) throw error;
      for (const entry of data) {
        if (!entry.name || /^\.{1,2}$|[\\/]/.test(entry.name)) throw new Error('Invalid storage entry.');
        const path = folder + '/' + entry.name;
        if (entry.id) paths.push(path);
        else await collect(path);
      }
      if (data.length < 100) break;
    }
  }
  for (let i = 0; i < paths.length; i += 100) {
    const { error } = await bucket.remove(paths.slice(i, i + 100));
    if (error) throw error;
  }
  const { data, error } = await bucket.list(root, { limit: 1 });
  if (error) throw error;
  if (data.length) throw new Error('Files remain in storage. Wait for uploads to finish and retry.');
}
