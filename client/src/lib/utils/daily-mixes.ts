import { Compass, Heart, AudioLines } from "lucide-react";

export const mixes = [
  {
    id: "discover",
    title: "Fresh finds",
    familiarity: 10,
    icon: Compass,
    description: "Mostly new to you",
  },
  {
    id: "blend",
    title: "Daily blend",
    familiarity: 50,
    icon: AudioLines,
    description: "A little of both",
  },
  {
    id: "familiar",
    title: "In rotation",
    familiarity: 90,
    icon: Heart,
    description: "More familiar songs",
  },
];
