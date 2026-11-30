/** What to do when there is no Apple Health data yet: shared by the Activity and Sleep tabs. */
export function HealthImportHelp() {
  return (
    <div className="activity-empty">
      <p>No Apple Health data yet.</p>
      <p className="quiet">
        On your iPhone, open Health, tap your profile, then Export All Health Data, and send the zip to this computer. Then run{" "}
        <code>npm run health -- &lt;path to export.zip&gt;</code>.
      </p>
    </div>
  );
}
