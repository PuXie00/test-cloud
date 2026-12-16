import { ActionBuilderRightSidebar } from "../action-builder/action-builder-right-sidebar";
import { ContentLibraryPanel } from "../action-builder/content-library/content-library-panel";
import { EditorDock } from "../action-builder/editor-dock/editor-dock";
import { AuthoringProgramPanel } from "../program-panel/authoring-program-panel";
import { programKeyEvents } from "../program-panel/program-key-events";

export const ActionWorkspace = () => (
  <div className="grid min-h-0 min-w-0 flex-1 grid-cols-[minmax(0,23.5fr)_minmax(0,54.5fr)_minmax(0,22fr)] grid-rows-[minmax(0,55fr)_minmax(0,45fr)] gap-1">
    <ContentLibraryPanel className="min-h-0 min-w-0" />
    <section aria-label="节目列表" data-panel-edit-scope data-panel-command-scope className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-lg bg-card"
      onKeyDownCapture={(event) => programKeyEvents.add(event.nativeEvent)}>
      <AuthoringProgramPanel title="节目列表" />
    </section>
    <EditorDock className="col-span-2 row-start-2 h-full min-h-0 min-w-0" />
    <div className="col-start-3 row-span-2 row-start-1 min-h-0 min-w-0">
      <ActionBuilderRightSidebar propertiesOnly />
    </div>
  </div>
);
