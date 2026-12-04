import { Component, inject, OnInit, signal } from '@angular/core';
import { Api, Project, StoredFile, User } from './api';

@Component({
  selector: 'app-root',
  templateUrl: './app.html',
  styleUrl: './app.css',
})
export class App implements OnInit {
  private readonly api = inject(Api);

  protected readonly user = signal<User | null>(null);
  protected readonly loading = signal(true);
  protected readonly error = signal<string | null>(null);

  protected readonly email = signal('');
  protected readonly password = signal('');

  protected readonly projects = signal<Project[]>([]);
  protected readonly newProject = signal('');
  protected readonly files = signal<StoredFile[]>([]);

  async ngOnInit(): Promise<void> {
    await this.run(async () => {
      const user = await this.api.me();
      this.user.set(user);
      if (user) await this.loadData();
    });
    this.loading.set(false);
  }

  protected signup(): Promise<void> {
    return this.run(async () => {
      this.user.set(await this.api.signup(this.email(), this.password()));
      await this.afterLogin();
    });
  }

  protected login(): Promise<void> {
    return this.run(async () => {
      this.user.set(await this.api.login(this.email(), this.password()));
      await this.afterLogin();
    });
  }

  protected logout(): Promise<void> {
    return this.run(async () => {
      await this.api.logout();
      this.user.set(null);
      this.projects.set([]);
      this.files.set([]);
    });
  }

  protected createProject(): Promise<void> {
    return this.run(async () => {
      await this.api.rpc<Project>('create_project', { project_name: this.newProject() });
      this.newProject.set('');
      await this.loadProjects();
    });
  }

  protected deleteProject(project: Project): Promise<void> {
    return this.run(async () => {
      await this.api.rpc<boolean>('delete_project', { project_id: project.id });
      await this.loadProjects();
    });
  }

  protected uploadFile(input: HTMLInputElement): Promise<void> {
    const file = input.files?.[0];
    if (!file) return Promise.resolve();
    return this.run(async () => {
      await this.api.uploadFile(file);
      input.value = '';
      await this.loadFiles();
    });
  }

  protected deleteFile(file: StoredFile): Promise<void> {
    return this.run(async () => {
      await this.api.deleteFile(file.id);
      await this.loadFiles();
    });
  }

  protected value(event: Event): string {
    return (event.target as HTMLInputElement).value;
  }

  private async afterLogin(): Promise<void> {
    this.password.set('');
    await this.loadData();
  }

  private async loadData(): Promise<void> {
    await Promise.all([this.loadProjects(), this.loadFiles()]);
  }

  private async loadProjects(): Promise<void> {
    this.projects.set(await this.api.rpc<Project[]>('list_my_projects'));
  }

  private async loadFiles(): Promise<void> {
    this.files.set(await this.api.listFiles());
  }

  private async run(action: () => Promise<void>): Promise<void> {
    this.error.set(null);
    try {
      await action();
    } catch (e) {
      this.error.set(e instanceof Error ? e.message : String(e));
    }
  }
}
