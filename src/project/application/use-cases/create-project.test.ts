import { describe, expect, it, vi } from "vitest";
import { CreateProjectUseCase } from "./create-project.js";

describe("create a project", () => {
  it.each([true, false])("installs dependencies only when requested (%s)", async (install) => {
    const write = vi.fn(async () => ({}));
    const installDependencies = vi.fn(async () => {
      expect(write).toHaveBeenCalledOnce();
    });
    const load = vi.fn(async () => []);
    const create = new CreateProjectUseCase({ write }, { install: installDependencies }, { load });

    await create.execute({
      directory: "/projects/demo",
      name: "demo",
      force: false,
      install,
    });

    expect(write).toHaveBeenCalledWith(
      "/projects/demo",
      expect.objectContaining({ loadRemotionSkills: expect.any(Function) }),
      false,
    );
    expect(installDependencies).toHaveBeenCalledTimes(install ? 1 : 0);
  });

  it("does not install anything if the project directory rejects the operation", async () => {
    const failure = new Error("Project directory is not empty");
    const install = vi.fn();
    const load = vi.fn();
    const create = new CreateProjectUseCase(
      { write: vi.fn().mockRejectedValue(failure) },
      { install },
      { load },
    );

    await expect(
      create.execute({
        directory: "/projects/demo",
        name: "demo",
        force: false,
        install: true,
      }),
    ).rejects.toBe(failure);
    expect(install).not.toHaveBeenCalled();
    expect(load).not.toHaveBeenCalled();
  });
});
