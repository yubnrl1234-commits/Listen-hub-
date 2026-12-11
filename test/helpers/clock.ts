export class FakeClock {
  value = 0;

  now = (): number => this.value;

  advance(ms: number): void {
    this.value += ms;
  }
}
