import { useThree } from "@react-three/fiber";
import { ThreeCanvas } from "@remotion/three";
import { useProductShot, useTheme } from "motion-design-studio/runtime";
import { useLayoutEffect } from "react";
import { AbsoluteFill, usePixelDensity, useVideoConfig } from "remotion";

function ProductCamera({ position: [x, y, z] }: { position: [number, number, number] }) {
  const camera = useThree((state) => state.camera);
  const invalidate = useThree((state) => state.invalidate);
  useLayoutEffect(() => {
    camera.position.set(x, y, z);
    camera.lookAt(0, 0, 0);
    invalidate();
  }, [camera, invalidate, x, y, z]);
  return null;
}

export default function Speaker() {
  const { width, height } = useVideoConfig();
  const shot = useProductShot();
  const { grille, driver, plinth, background, text } = useTheme().tokens.color;
  const density = usePixelDensity();

  return (
    <AbsoluteFill>
      <ThreeCanvas width={width} height={height} dpr={density} frameloop="demand" camera={{ fov: shot.camera.fov }}>
        <ProductCamera position={shot.camera.position} />
        <color attach="background" args={[shot.background]} />
        <ambientLight {...shot.ambientLight} />
        <directionalLight {...shot.keyLight} />
        <mesh>
          <boxGeometry args={[2, 1, 0.6]} />
          <meshStandardMaterial {...shot.material} />
        </mesh>
        {[-0.52, 0.52].map((x) => (
          <group key={x} position={[x, 0, 0.34]} rotation={[Math.PI / 2, 0, 0]}>
            <mesh>
              <cylinderGeometry args={[0.38, 0.38, 0.1, 48]} />
              <meshStandardMaterial color={typeof grille === "object" ? grille.$value.hex : background.$value.hex} roughness={0.85} />
            </mesh>
            <mesh position={[0, 0.06, 0]}>
              <cylinderGeometry args={[0.17, 0.17, 0.04, 32]} />
              <meshStandardMaterial color={typeof driver === "object" ? driver.$value.hex : background.$value.hex} roughness={0.5} />
            </mesh>
          </group>
        ))}
        <mesh position={[0, -0.62, 0]}>
          <cylinderGeometry args={[1.3, 1.4, 0.23, 64]} />
          <meshStandardMaterial color={typeof plinth === "object" ? plinth.$value.hex : background.$value.hex} roughness={0.7} />
        </mesh>
      </ThreeCanvas>
      <div style={{ position: "absolute", top: 24, left: 28, color: text.$value.hex, fontFamily: "system-ui", fontSize: 20, letterSpacing: 5 }}>
        SIGNAL / 01
      </div>
    </AbsoluteFill>
  );
}
