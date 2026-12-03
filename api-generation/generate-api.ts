import fs from "node:fs";
import path from "node:path";
import { Project } from "ts-morph";

const project = new Project({ tsConfigFilePath: "tsconfig.json" });

// Берём файлы компонентов из папки components
const sourceFiles = project.getSourceFiles("src/components/*/*.tsx");

for (const file of sourceFiles) {
  const dirPath = path.dirname(file.getFilePath());
  const componentName = path.basename(dirPath); // Например, "Button"

  const propsInterface = file.getInterface(`${componentName}Props`);
  if (!propsInterface) continue;

  const propsApi = propsInterface.getProperties().map((prop) => ({
    name: prop.getName(),
    type: prop.getType().getText(prop),
    required: !prop.hasQuestionToken(),
    description: prop.getJsDocs()[0]?.getDescription().trim() ?? "",
  }));

  fs.writeFileSync(
    path.join(dirPath, "props.json"),
    JSON.stringify(propsApi, null, 2)
  );
}
