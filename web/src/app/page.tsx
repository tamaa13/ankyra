import { FilmStill } from "@/components/landing/FilmStill";
import { Hero, storyCopy } from "@/components/landing/Hero";
import { Sections } from "@/components/landing/Sections";
import { landingTape } from "@/components/landing/tape";
import { night } from "@/lib/evidence/oct10";

export default function Home() {
  // (computed at build: the 10 Oct 2025 evidence never changes at run time)
  const n = night("SOL");
  const tape = landingTape(n);
  return (
    <main>
      <Hero tape={tape} />
      <FilmStill c={storyCopy(tape)} />
      <Sections n={n} />
    </main>
  );
}
