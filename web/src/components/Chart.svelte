<script lang="ts">
  import { tr } from "../lib/i18n";
  import { onMount } from "svelte";
  import * as echarts from "echarts/core";
  import { BarChart, CustomChart, LineChart } from "echarts/charts";
  import { DataZoomComponent, GridComponent, LegendComponent, MarkAreaComponent, MarkLineComponent, TooltipComponent, VisualMapComponent } from "echarts/components";
  import { CanvasRenderer } from "echarts/renderers";

  echarts.use([LineChart, BarChart, CustomChart, GridComponent, TooltipComponent, DataZoomComponent, LegendComponent, MarkAreaComponent, MarkLineComponent, VisualMapComponent, CanvasRenderer]);

  let { option, height = 260, label = tr("Graphique") }: { option: echarts.EChartsCoreOption; height?: number; label?: string } = $props();
  let el: HTMLDivElement;
  let chart: echarts.ECharts | null = null;

  onMount(() => {
    chart = echarts.init(el, undefined, { renderer: "canvas" });
    chart.setOption(option, true);
    const ro = new ResizeObserver(() => chart?.resize());
    ro.observe(el);
    const mq = matchMedia("(prefers-color-scheme: dark)");
    const redraw = () => chart?.setOption(option, true);
    mq.addEventListener("change", redraw);
    return () => {
      ro.disconnect();
      mq.removeEventListener("change", redraw);
      chart?.dispose();
    };
  });

  $effect(() => {
    if (chart) chart.setOption(option, true);
  });
</script>

<div class="chart" bind:this={el} style:height="{height}px" role="img" aria-label={label}></div>

<style>
  .chart {
    width: 100%;
  }
</style>
