import { useContext } from "react";
import type { ProjectSetup } from "@/app/project/project-document-types";
import { ProjectContext } from "@/app/project/project-provider";

/** 工程里搭建的内容（模型、电机、存过的分组）；没打开工程时为 undefined */
export const useProjectSetup = (): ProjectSetup | undefined =>
  useContext(ProjectContext)?.currentProject?.document?.setup;
